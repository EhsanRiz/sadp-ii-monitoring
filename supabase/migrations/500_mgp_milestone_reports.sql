-- =============================================================================
-- 500 — Milestone (M1) report module
--
-- Builds the financial part of an enterprise's milestone report — Cashbook,
-- Financial Report and Reconciliation of Grant Bank Statement — from uploaded
-- bank statements, proofs of payment and their authorisation audit trails
-- (read by the mgp-extract-report-doc edge function). The cover page and
-- executive summary are pasted in and printed with the financial documents.
--
--  mgp_reports         one per enterprise per milestone (header, pasted text)
--  mgp_report_lines    approved budget items (planned cost, section A..F/II/III)
--  mgp_report_docs     uploaded files + what was read from them
--  mgp_report_txns     bank-statement transactions = the cashbook entries
--  mgp_report_versions immutable snapshots written on Save
--
-- Access follows the tracker: members read, editors write, admins delete.
-- A saved report is locked until reopened (new version), like budgets (480).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.mgp_reports (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tracking_id             uuid NOT NULL REFERENCES public.mgp_tracking(id) ON DELETE CASCADE,
  milestone               text NOT NULL DEFAULT 'm1' CHECK (milestone IN ('m1','m2')),
  budget_allocation_id    uuid REFERENCES public.mgp_budget_allocations(id) ON DELETE SET NULL,
  beneficiary_name        text NOT NULL,
  district                text,
  place_of_implementation text,
  grant_number            text,
  grant_duration          text NOT NULL DEFAULT '1 Year',
  report_number           text NOT NULL DEFAULT '1',
  period_from             date,
  period_to               date,
  reporting_date          date,
  principal_applicant     text,
  service_provider        text,
  bank_name               text,            -- shown as the supplier on interest / bank-charge rows
  -- bank balances for the reconciliation (filled from the statements, editable)
  opening_balance_lsl     numeric(14,2),
  closing_balance_lsl     numeric(14,2),
  -- source-of-funds split on the financial report
  beneficiary_pct         numeric(5,2) NOT NULL DEFAULT 20,
  ifad_pct                numeric(5,2) NOT NULL DEFAULT 20,
  ida_pct                 numeric(5,2) NOT NULL DEFAULT 60,
  -- pasted from elsewhere, printed with the financial documents
  cover_html              text,
  summary_html            text,
  status                  text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','saved')),
  version                 integer NOT NULL DEFAULT 1,
  created_by              uuid REFERENCES public.mgp_users(id),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_by              uuid REFERENCES public.mgp_users(id),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  saved_by                uuid REFERENCES public.mgp_users(id),
  saved_at                timestamptz,
  UNIQUE (tracking_id, milestone)
);
ALTER TABLE public.mgp_reports ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS mgp_reports_budget_idx ON public.mgp_reports(budget_allocation_id);
CREATE INDEX IF NOT EXISTS mgp_reports_created_by_idx ON public.mgp_reports(created_by);
CREATE INDEX IF NOT EXISTS mgp_reports_updated_by_idx ON public.mgp_reports(updated_by);
CREATE INDEX IF NOT EXISTS mgp_reports_saved_by_idx ON public.mgp_reports(saved_by);

-- Approved budget items (rows of the financial report).
CREATE TABLE IF NOT EXISTS public.mgp_report_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id   uuid NOT NULL REFERENCES public.mgp_reports(id) ON DELETE CASCADE,
  position    integer NOT NULL DEFAULT 0,
  section     text NOT NULL DEFAULT 'A' CHECK (section IN ('A','B','C','D','E','F','II','III')),
  item        text NOT NULL DEFAULT '',
  planned_lsl numeric(14,2),
  notes       text,              -- "Notes on differences"
  updated_by  uuid REFERENCES public.mgp_users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mgp_report_lines ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS mgp_report_lines_report_idx ON public.mgp_report_lines(report_id, position);
CREATE INDEX IF NOT EXISTS mgp_report_lines_updated_by_idx ON public.mgp_report_lines(updated_by);

-- Uploaded documents.
CREATE TABLE IF NOT EXISTS public.mgp_report_docs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id         uuid NOT NULL REFERENCES public.mgp_reports(id) ON DELETE CASCADE,
  storage_path      text,
  original_filename text,
  mime_type         text,
  size_bytes        integer,
  doc_type          text CHECK (doc_type IN ('bank_statement','proof_of_payment','audit_trail','mixed','other')),
  -- { statements: [...], payments: [...] } as read by the edge function
  extracted         jsonb NOT NULL DEFAULT '{}'::jsonb,
  warnings          jsonb NOT NULL DEFAULT '[]'::jsonb,
  extraction_status text NOT NULL DEFAULT 'pending'
                    CHECK (extraction_status IN ('pending','extracting','done','failed','manual')),
  extraction_notes  text,
  include_in_pack   boolean NOT NULL DEFAULT true,
  created_by        uuid REFERENCES public.mgp_users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid REFERENCES public.mgp_users(id),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mgp_report_docs ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS mgp_report_docs_report_idx ON public.mgp_report_docs(report_id);
CREATE INDEX IF NOT EXISTS mgp_report_docs_created_by_idx ON public.mgp_report_docs(created_by);
CREATE INDEX IF NOT EXISTS mgp_report_docs_updated_by_idx ON public.mgp_report_docs(updated_by);

-- Bank-statement transactions (the cashbook entries).
CREATE TABLE IF NOT EXISTS public.mgp_report_txns (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id      uuid NOT NULL REFERENCES public.mgp_reports(id) ON DELETE CASCADE,
  doc_id         uuid REFERENCES public.mgp_report_docs(id) ON DELETE SET NULL,
  statement_no   text,
  txn_date       date,
  description    text NOT NULL DEFAULT '',
  reference      text,
  amount_lsl     numeric(14,2) NOT NULL CHECK (amount_lsl >= 0),
  direction      text NOT NULL CHECK (direction IN ('credit','debit')),
  balance_lsl    numeric(14,2),
  -- what it is on the cashbook
  kind           text NOT NULL DEFAULT 'unclassified' CHECK (kind IN (
                   'unclassified','contribution','sadp','payment','bank_charge','interest','other_in','other_out','exclude')),
  line_id        uuid REFERENCES public.mgp_report_lines(id) ON DELETE SET NULL,
  section        text CHECK (section IN ('A','B','C','D','E','F','II','III')),  -- cashbook heading override
  supplier       text,
  cb_description text,
  pop_doc_id     uuid REFERENCES public.mgp_report_docs(id) ON DELETE SET NULL,  -- matched proof of payment
  pop_index      integer,
  manual         boolean NOT NULL DEFAULT false,  -- typed in, not read from a statement
  updated_by     uuid REFERENCES public.mgp_users(id),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mgp_report_txns ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS mgp_report_txns_report_idx ON public.mgp_report_txns(report_id, txn_date);
CREATE INDEX IF NOT EXISTS mgp_report_txns_doc_idx ON public.mgp_report_txns(doc_id);
CREATE INDEX IF NOT EXISTS mgp_report_txns_pop_idx ON public.mgp_report_txns(pop_doc_id);
CREATE INDEX IF NOT EXISTS mgp_report_txns_line_idx ON public.mgp_report_txns(line_id);
CREATE INDEX IF NOT EXISTS mgp_report_txns_updated_by_idx ON public.mgp_report_txns(updated_by);

CREATE TABLE IF NOT EXISTS public.mgp_report_versions (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES public.mgp_reports(id) ON DELETE CASCADE,
  version   integer NOT NULL,
  snapshot  jsonb NOT NULL,
  saved_by  uuid REFERENCES public.mgp_users(id),
  saved_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (report_id, version)
);
ALTER TABLE public.mgp_report_versions ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS mgp_report_versions_saved_by_idx ON public.mgp_report_versions(saved_by);

-- ---------- RLS ----------------------------------------------------------------
CREATE POLICY mgp_reports_select ON public.mgp_reports FOR SELECT TO authenticated USING ((SELECT public.mgp_is_member()));
CREATE POLICY mgp_reports_insert ON public.mgp_reports FOR INSERT TO authenticated WITH CHECK ((SELECT public.mgp_can_edit()));
CREATE POLICY mgp_reports_update ON public.mgp_reports FOR UPDATE TO authenticated USING ((SELECT public.mgp_can_edit())) WITH CHECK ((SELECT public.mgp_can_edit()));
CREATE POLICY mgp_reports_delete ON public.mgp_reports FOR DELETE TO authenticated USING ((SELECT public.mgp_is_admin()));

CREATE POLICY mgp_report_lines_select ON public.mgp_report_lines FOR SELECT TO authenticated USING ((SELECT public.mgp_is_member()));
CREATE POLICY mgp_report_lines_insert ON public.mgp_report_lines FOR INSERT TO authenticated WITH CHECK ((SELECT public.mgp_can_edit()));
CREATE POLICY mgp_report_lines_update ON public.mgp_report_lines FOR UPDATE TO authenticated USING ((SELECT public.mgp_can_edit())) WITH CHECK ((SELECT public.mgp_can_edit()));
CREATE POLICY mgp_report_lines_delete ON public.mgp_report_lines FOR DELETE TO authenticated USING ((SELECT public.mgp_can_edit()));

CREATE POLICY mgp_report_docs_select ON public.mgp_report_docs FOR SELECT TO authenticated USING ((SELECT public.mgp_is_member()));
CREATE POLICY mgp_report_docs_insert ON public.mgp_report_docs FOR INSERT TO authenticated WITH CHECK ((SELECT public.mgp_can_edit()));
CREATE POLICY mgp_report_docs_update ON public.mgp_report_docs FOR UPDATE TO authenticated USING ((SELECT public.mgp_can_edit())) WITH CHECK ((SELECT public.mgp_can_edit()));
CREATE POLICY mgp_report_docs_delete ON public.mgp_report_docs FOR DELETE TO authenticated USING ((SELECT public.mgp_can_edit()));

CREATE POLICY mgp_report_txns_select ON public.mgp_report_txns FOR SELECT TO authenticated USING ((SELECT public.mgp_is_member()));
CREATE POLICY mgp_report_txns_insert ON public.mgp_report_txns FOR INSERT TO authenticated WITH CHECK ((SELECT public.mgp_can_edit()));
CREATE POLICY mgp_report_txns_update ON public.mgp_report_txns FOR UPDATE TO authenticated USING ((SELECT public.mgp_can_edit())) WITH CHECK ((SELECT public.mgp_can_edit()));
CREATE POLICY mgp_report_txns_delete ON public.mgp_report_txns FOR DELETE TO authenticated USING ((SELECT public.mgp_can_edit()));

CREATE POLICY mgp_report_versions_select ON public.mgp_report_versions FOR SELECT TO authenticated USING ((SELECT public.mgp_is_member()));

-- ---------- Triggers: who/when + lock while saved -------------------------------
CREATE OR REPLACE FUNCTION public.mgp_report_before()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := coalesce(public.mgp_current_user_id(), NEW.created_by);
    NEW.status := 'draft';
    NEW.version := 1;
    NEW.saved_by := NULL;
    NEW.saved_at := NULL;
  ELSIF coalesce(current_setting('mgp.report_rpc', true), '') <> '1' THEN
    IF OLD.status = 'saved' THEN
      RAISE EXCEPTION 'This report is saved. Reopen it to make changes.';
    END IF;
    NEW.status := OLD.status;
    NEW.version := OLD.version;
    NEW.saved_by := OLD.saved_by;
    NEW.saved_at := OLD.saved_at;
  END IF;
  NEW.updated_by := coalesce(public.mgp_current_user_id(), NEW.updated_by);
  NEW.updated_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mgp_report_before_trg ON public.mgp_reports;
CREATE TRIGGER mgp_report_before_trg BEFORE INSERT OR UPDATE ON public.mgp_reports
  FOR EACH ROW EXECUTE FUNCTION public.mgp_report_before();

CREATE OR REPLACE FUNCTION public.mgp_report_child_before()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  st text;
  rid uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.report_id ELSE NEW.report_id END;
BEGIN
  SELECT r.status INTO st FROM public.mgp_reports r WHERE r.id = rid;
  IF st = 'saved' THEN
    RAISE EXCEPTION 'This report is saved. Reopen it to make changes.';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.report_id <> OLD.report_id THEN
    RAISE EXCEPTION 'Rows cannot move between reports.';
  END IF;
  IF TG_TABLE_NAME = 'mgp_report_docs' AND TG_OP = 'INSERT' THEN
    NEW.created_by := coalesce(public.mgp_current_user_id(), NEW.created_by);
  END IF;
  NEW.updated_by := coalesce(public.mgp_current_user_id(), NEW.updated_by);
  NEW.updated_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mgp_report_lines_before_trg ON public.mgp_report_lines;
CREATE TRIGGER mgp_report_lines_before_trg BEFORE INSERT OR UPDATE OR DELETE ON public.mgp_report_lines
  FOR EACH ROW EXECUTE FUNCTION public.mgp_report_child_before();
DROP TRIGGER IF EXISTS mgp_report_docs_before_trg ON public.mgp_report_docs;
CREATE TRIGGER mgp_report_docs_before_trg BEFORE INSERT OR UPDATE OR DELETE ON public.mgp_report_docs
  FOR EACH ROW EXECUTE FUNCTION public.mgp_report_child_before();
DROP TRIGGER IF EXISTS mgp_report_txns_before_trg ON public.mgp_report_txns;
CREATE TRIGGER mgp_report_txns_before_trg BEFORE INSERT OR UPDATE OR DELETE ON public.mgp_report_txns
  FOR EACH ROW EXECUTE FUNCTION public.mgp_report_child_before();

-- ---------- Save / reopen ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mgp_report_save(p_report_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  r public.mgp_reports;
  uid uuid := public.mgp_current_user_id();
BEGIN
  IF NOT public.mgp_can_edit() THEN RAISE EXCEPTION 'Not allowed'; END IF;
  SELECT * INTO r FROM public.mgp_reports WHERE id = p_report_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Report not found'; END IF;
  IF r.status = 'saved' THEN RETURN r.version; END IF;

  PERFORM set_config('mgp.report_rpc', '1', true);
  UPDATE public.mgp_reports SET status = 'saved', saved_by = uid, saved_at = now()
   WHERE id = p_report_id RETURNING * INTO r;
  PERFORM set_config('mgp.report_rpc', '', true);

  INSERT INTO public.mgp_report_versions (report_id, version, snapshot, saved_by, saved_at)
  VALUES (
    r.id, r.version,
    jsonb_build_object(
      'report', to_jsonb(r),
      'lines', coalesce((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.position, l.updated_at)
                           FROM public.mgp_report_lines l WHERE l.report_id = r.id), '[]'::jsonb),
      'docs', coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.created_at)
                          FROM public.mgp_report_docs d WHERE d.report_id = r.id), '[]'::jsonb),
      'txns', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.txn_date, t.updated_at)
                          FROM public.mgp_report_txns t WHERE t.report_id = r.id), '[]'::jsonb)
    ),
    uid, r.saved_at
  )
  ON CONFLICT (report_id, version) DO UPDATE
    SET snapshot = EXCLUDED.snapshot, saved_by = EXCLUDED.saved_by, saved_at = EXCLUDED.saved_at;
  RETURN r.version;
END $$;

CREATE OR REPLACE FUNCTION public.mgp_report_reopen(p_report_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  r public.mgp_reports;
BEGIN
  IF NOT public.mgp_can_edit() THEN RAISE EXCEPTION 'Not allowed'; END IF;
  SELECT * INTO r FROM public.mgp_reports WHERE id = p_report_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Report not found'; END IF;
  IF r.status = 'draft' THEN RETURN r.version; END IF;
  PERFORM set_config('mgp.report_rpc', '1', true);
  UPDATE public.mgp_reports SET status = 'draft', version = r.version + 1, saved_by = NULL, saved_at = NULL
   WHERE id = p_report_id RETURNING * INTO r;
  PERFORM set_config('mgp.report_rpc', '', true);
  RETURN r.version;
END $$;

REVOKE ALL ON FUNCTION public.mgp_report_save(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mgp_report_reopen(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mgp_report_save(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mgp_report_reopen(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.mgp_report_before() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mgp_report_child_before() FROM PUBLIC, anon, authenticated;

-- ---------- Storage: uploaded statements / proofs ------------------------------------
-- Path: {report_id}/{uuid}.{ext}
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('mgp-reports', 'mgp-reports', false, 31457280,
        ARRAY['application/pdf','image/jpeg','image/png','image/webp']::text[])
ON CONFLICT (id) DO NOTHING;

CREATE POLICY mgp_reports_obj_select ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'mgp-reports' AND (SELECT public.mgp_is_member()));
CREATE POLICY mgp_reports_obj_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'mgp-reports' AND (SELECT public.mgp_can_edit()));
CREATE POLICY mgp_reports_obj_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'mgp-reports' AND (SELECT public.mgp_can_edit()));

-- ---------- Realtime ---------------------------------------------------------------
DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.mgp_reports; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.mgp_report_lines; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.mgp_report_docs; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.mgp_report_txns; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.mgp_report_versions; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
