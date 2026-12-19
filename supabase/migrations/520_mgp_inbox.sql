-- =============================================================================
-- 520 — Email-in documents ("Inbox")
--
-- Staff email an enterprise's quotations, procurement plan and bank documents
-- to one address (Cloudflare Email Routing → workers/inbound-mail → edge
-- function mgp-inbound-email). Each email becomes an mgp_inbox row, each
-- attachment an mgp_inbox_files row (file kept in the private mgp-inbox
-- bucket). mgp-inbound-process sorts every file and feeds it into the
-- enterprise's draft budget allocation (quotes, procurement plan) or milestone
-- report (bank statements, proofs of payment); staff check and save as usual.
--
-- Rows are written only by the edge functions (service role); members read.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.mgp_inbox (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  received_at   timestamptz NOT NULL DEFAULT now(),
  from_email    text NOT NULL,
  from_name     text,
  user_id       uuid REFERENCES public.mgp_users(id) ON DELETE SET NULL,
  subject       text,
  body_text     text,
  tracking_id   uuid REFERENCES public.mgp_tracking(id) ON DELETE SET NULL,
  milestone     text CHECK (milestone IN ('m1','m2')),
  match_note    text,
  candidates    jsonb NOT NULL DEFAULT '[]'::jsonb,
  allocation_id uuid REFERENCES public.mgp_budget_allocations(id) ON DELETE SET NULL,
  report_id     uuid REFERENCES public.mgp_reports(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'received'
                CHECK (status IN ('received','unmatched','processing','done','failed')),
  files_total   integer NOT NULL DEFAULT 0,
  files_left    integer NOT NULL DEFAULT 0,
  summary       text,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mgp_inbox ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS mgp_inbox_received_idx ON public.mgp_inbox(received_at DESC);
CREATE INDEX IF NOT EXISTS mgp_inbox_tracking_idx ON public.mgp_inbox(tracking_id);
CREATE INDEX IF NOT EXISTS mgp_inbox_user_idx ON public.mgp_inbox(user_id);
CREATE INDEX IF NOT EXISTS mgp_inbox_alloc_idx ON public.mgp_inbox(allocation_id);
CREATE INDEX IF NOT EXISTS mgp_inbox_report_idx ON public.mgp_inbox(report_id);

CREATE TABLE IF NOT EXISTS public.mgp_inbox_files (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inbox_id      uuid NOT NULL REFERENCES public.mgp_inbox(id) ON DELETE CASCADE,
  position      integer NOT NULL DEFAULT 0,
  filename      text,
  mime_type     text,
  size_bytes    integer,
  storage_path  text,
  kind          text NOT NULL DEFAULT 'pending'
                CHECK (kind IN ('pending','quotation','procurement_plan','bank_document','other','unsupported')),
  status        text NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','processing','done','failed','skipped')),
  note          text,
  quotation_id  uuid REFERENCES public.mgp_quotations(id) ON DELETE SET NULL,
  report_doc_id uuid REFERENCES public.mgp_report_docs(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mgp_inbox_files ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS mgp_inbox_files_inbox_idx ON public.mgp_inbox_files(inbox_id, position);
CREATE INDEX IF NOT EXISTS mgp_inbox_files_quote_idx ON public.mgp_inbox_files(quotation_id);
CREATE INDEX IF NOT EXISTS mgp_inbox_files_doc_idx ON public.mgp_inbox_files(report_doc_id);

CREATE POLICY mgp_inbox_select ON public.mgp_inbox FOR SELECT TO authenticated
  USING ((SELECT public.mgp_is_member()));
CREATE POLICY mgp_inbox_delete ON public.mgp_inbox FOR DELETE TO authenticated
  USING ((SELECT public.mgp_is_admin()));
CREATE POLICY mgp_inbox_files_select ON public.mgp_inbox_files FOR SELECT TO authenticated
  USING ((SELECT public.mgp_is_member()));

-- Counts a finished file; returns how many are still to go (the last one
-- triggers the wrap-up: grouping quotes into budget items, etc.).
CREATE OR REPLACE FUNCTION public.mgp_inbox_file_finished(p_inbox_id uuid)
RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  UPDATE public.mgp_inbox
     SET files_left = greatest(files_left - 1, 0), updated_at = now()
   WHERE id = p_inbox_id
  RETURNING files_left
$$;
REVOKE ALL ON FUNCTION public.mgp_inbox_file_finished(uuid) FROM PUBLIC, anon, authenticated;

-- Enterprise matching for an email subject: best matches among the tracker's
-- enterprises (short name, organisation name or custom name) by how well the
-- name appears in the subject. "(Pty) Ltd" etc. are ignored; names of 4
-- characters or fewer must appear as a whole word. Service role only.
CREATE OR REPLACE FUNCTION public.mgp_match_enterprise(p_subject text)
RETURNS TABLE (tracking_id uuid, name text, organisation_name text, district text,
               community_council text, service_provider text, lifecycle_stage text, score real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH c AS (
    SELECT t.id AS tracking_id,
           coalesce(nullif(e.beneficiary_short_name, ''), e.applicant_organisation_name, t.custom_name) AS name,
           coalesce(e.applicant_organisation_name, t.custom_name) AS organisation_name,
           coalesce(d.name, t.custom_district) AS district,
           cc.name AS community_council,
           nullif(trim(e.service_provider_name), '') AS service_provider,
           t.lifecycle_stage
      FROM public.mgp_tracking t
      LEFT JOIN public.enterprises e ON e.id = t.enterprise_id
      LEFT JOIN public.districts d ON d.id = e.district_id
      LEFT JOIN public.community_councils cc ON cc.id = e.community_council_id
     WHERE t.stage <> 'withdrawn'
  ),
  k AS (
    SELECT c.tracking_id,
           btrim(regexp_replace(regexp_replace(lower(v),
             '\((pty)\)|\m(pty|ltd|limited|company|co|the|t/a)\M|[.,()]', ' ', 'g'), '\s+', ' ', 'g')) AS kv
      FROM c, LATERAL (VALUES (c.name), (c.organisation_name)) x(v)
     WHERE v IS NOT NULL
  ),
  s AS (
    SELECT k.tracking_id,
           max(CASE WHEN length(k.kv) <= 4
                    THEN CASE WHEN lower(p_subject) ~ ('\m' || regexp_replace(k.kv, '([^a-z0-9 ])', '\\\1', 'g') || '\M') THEN 1 ELSE 0 END
                    ELSE word_similarity(k.kv, lower(p_subject)) END)::real AS score
      FROM k WHERE k.kv <> ''
     GROUP BY k.tracking_id
  )
  SELECT c.tracking_id, c.name, c.organisation_name, c.district, c.community_council,
         c.service_provider, c.lifecycle_stage, s.score
    FROM c JOIN s USING (tracking_id)
   WHERE c.name IS NOT NULL
   ORDER BY s.score DESC, c.name
   LIMIT 5
$$;
REVOKE ALL ON FUNCTION public.mgp_match_enterprise(text) FROM PUBLIC, anon, authenticated;

-- ---------- Storage: emailed attachments (kept as received) ----------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('mgp-inbox', 'mgp-inbox', false, 31457280, NULL)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY mgp_inbox_obj_select ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'mgp-inbox' AND (SELECT public.mgp_is_member()));

DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.mgp_inbox;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.mgp_inbox_files;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
