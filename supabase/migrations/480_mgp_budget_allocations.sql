-- =============================================================================
-- 480 — Budget Allocation module (Milestone N Budget Allocation form)
--
-- One allocation per enterprise per milestone. A field officer enters the
-- budget items (procurement plan figures), uploads supplier quotations (read by
-- the mgp-extract-quotation edge function), picks the proposed supplier per
-- item and saves. Saving locks the allocation and writes a full snapshot to
-- mgp_budget_versions; reopening bumps the version and unlocks it.
--
-- Access follows the tracker: members read, editors (member/admin) write,
-- admins delete. Rows of a saved allocation cannot be changed until reopened.
-- =============================================================================

-- ---------- Allocations ------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.mgp_budget_allocations (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tracking_id          uuid NOT NULL REFERENCES public.mgp_tracking(id) ON DELETE CASCADE,
  milestone            text NOT NULL CHECK (milestone IN ('m1','m2')),
  round_label          text NOT NULL DEFAULT '3',
  district             text,
  beneficiary_name     text NOT NULL,
  project_number       text,
  milestone_amount_lsl numeric(14,2),
  beneficiary_rep      text,
  sp_rep               text,
  pfo_name             text,
  status               text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','saved')),
  version              integer NOT NULL DEFAULT 1,
  created_by           uuid REFERENCES public.mgp_users(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           uuid REFERENCES public.mgp_users(id),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  saved_by             uuid REFERENCES public.mgp_users(id),
  saved_at             timestamptz,
  UNIQUE (tracking_id, milestone)
);
ALTER TABLE public.mgp_budget_allocations ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS mgp_budget_alloc_created_by_idx ON public.mgp_budget_allocations(created_by);
CREATE INDEX IF NOT EXISTS mgp_budget_alloc_updated_by_idx ON public.mgp_budget_allocations(updated_by);
CREATE INDEX IF NOT EXISTS mgp_budget_alloc_saved_by_idx ON public.mgp_budget_allocations(saved_by);

-- ---------- Budget lines (one per budget item / table row) -------------------
CREATE TABLE IF NOT EXISTS public.mgp_budget_lines (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  allocation_id         uuid NOT NULL REFERENCES public.mgp_budget_allocations(id) ON DELETE CASCADE,
  position              integer NOT NULL DEFAULT 0,
  item                  text NOT NULL DEFAULT '',
  budgeted_lsl          numeric(14,2),
  budget_note           text,            -- e.g. "M88,170.58 used / M16,829.42 left"
  available_lsl         numeric(14,2),   -- funds left for this item, when less than budgeted
  proposed_quotation_id uuid,            -- FK added below (circular with quotations)
  comments              text,
  updated_by            uuid REFERENCES public.mgp_users(id),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mgp_budget_lines ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS mgp_budget_lines_alloc_idx ON public.mgp_budget_lines(allocation_id, position);
CREATE INDEX IF NOT EXISTS mgp_budget_lines_updated_by_idx ON public.mgp_budget_lines(updated_by);

-- ---------- Quotations ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.mgp_quotations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  allocation_id       uuid NOT NULL REFERENCES public.mgp_budget_allocations(id) ON DELETE CASCADE,
  line_id             uuid REFERENCES public.mgp_budget_lines(id) ON DELETE SET NULL,
  storage_path        text,
  original_filename   text,
  mime_type           text,
  size_bytes          integer,
  supplier            text,
  quote_date          date,
  quote_number        text,
  quoted_total_lsl    numeric(14,2),        -- grand total printed on the quote
  line_items          jsonb NOT NULL DEFAULT '[]'::jsonb,  -- [{description, qty, unit_price, total}]
  selected_item_index integer,              -- which quote line applies (null = whole quote)
  share_pct           numeric(5,2) NOT NULL DEFAULT 100 CHECK (share_pct > 0 AND share_pct <= 100),
  amount_lsl          numeric(14,2),        -- amount counted against the budget item
  suggested_item      text,                 -- budget item the reader thinks this quote is for
  warnings            jsonb NOT NULL DEFAULT '[]'::jsonb,
  extraction_status   text NOT NULL DEFAULT 'pending'
                      CHECK (extraction_status IN ('pending','extracting','done','failed','manual')),
  extraction_notes    text,
  created_by          uuid REFERENCES public.mgp_users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid REFERENCES public.mgp_users(id),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mgp_quotations ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS mgp_quotations_alloc_idx ON public.mgp_quotations(allocation_id);
CREATE INDEX IF NOT EXISTS mgp_quotations_line_idx ON public.mgp_quotations(line_id);
CREATE INDEX IF NOT EXISTS mgp_quotations_created_by_idx ON public.mgp_quotations(created_by);
CREATE INDEX IF NOT EXISTS mgp_quotations_updated_by_idx ON public.mgp_quotations(updated_by);

DO $$ BEGIN
  ALTER TABLE public.mgp_budget_lines
    ADD CONSTRAINT mgp_budget_lines_proposed_fk
    FOREIGN KEY (proposed_quotation_id) REFERENCES public.mgp_quotations(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS mgp_budget_lines_proposed_idx ON public.mgp_budget_lines(proposed_quotation_id);

-- ---------- Saved versions (immutable snapshots) -------------------------------
CREATE TABLE IF NOT EXISTS public.mgp_budget_versions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  allocation_id uuid NOT NULL REFERENCES public.mgp_budget_allocations(id) ON DELETE CASCADE,
  version       integer NOT NULL,
  snapshot      jsonb NOT NULL,
  saved_by      uuid REFERENCES public.mgp_users(id),
  saved_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (allocation_id, version)
);
ALTER TABLE public.mgp_budget_versions ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS mgp_budget_versions_saved_by_idx ON public.mgp_budget_versions(saved_by);

-- ---------- RLS ----------------------------------------------------------------
CREATE POLICY mgp_budget_alloc_select ON public.mgp_budget_allocations FOR SELECT TO authenticated
  USING ((SELECT public.mgp_is_member()));
CREATE POLICY mgp_budget_alloc_insert ON public.mgp_budget_allocations FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.mgp_can_edit()));
CREATE POLICY mgp_budget_alloc_update ON public.mgp_budget_allocations FOR UPDATE TO authenticated
  USING ((SELECT public.mgp_can_edit())) WITH CHECK ((SELECT public.mgp_can_edit()));
CREATE POLICY mgp_budget_alloc_delete ON public.mgp_budget_allocations FOR DELETE TO authenticated
  USING ((SELECT public.mgp_is_admin()));

CREATE POLICY mgp_budget_lines_select ON public.mgp_budget_lines FOR SELECT TO authenticated
  USING ((SELECT public.mgp_is_member()));
CREATE POLICY mgp_budget_lines_insert ON public.mgp_budget_lines FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.mgp_can_edit()));
CREATE POLICY mgp_budget_lines_update ON public.mgp_budget_lines FOR UPDATE TO authenticated
  USING ((SELECT public.mgp_can_edit())) WITH CHECK ((SELECT public.mgp_can_edit()));
CREATE POLICY mgp_budget_lines_delete ON public.mgp_budget_lines FOR DELETE TO authenticated
  USING ((SELECT public.mgp_can_edit()));

CREATE POLICY mgp_quotations_select ON public.mgp_quotations FOR SELECT TO authenticated
  USING ((SELECT public.mgp_is_member()));
CREATE POLICY mgp_quotations_insert ON public.mgp_quotations FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.mgp_can_edit()));
CREATE POLICY mgp_quotations_update ON public.mgp_quotations FOR UPDATE TO authenticated
  USING ((SELECT public.mgp_can_edit())) WITH CHECK ((SELECT public.mgp_can_edit()));
CREATE POLICY mgp_quotations_delete ON public.mgp_quotations FOR DELETE TO authenticated
  USING ((SELECT public.mgp_can_edit()));

-- versions are written only by mgp_budget_save()
CREATE POLICY mgp_budget_versions_select ON public.mgp_budget_versions FOR SELECT TO authenticated
  USING ((SELECT public.mgp_is_member()));

-- ---------- Triggers: who/when + lock while saved -------------------------------
CREATE OR REPLACE FUNCTION public.mgp_budget_alloc_before()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := coalesce(public.mgp_current_user_id(), NEW.created_by);
    NEW.status := 'draft';
    NEW.version := 1;
    NEW.saved_by := NULL;
    NEW.saved_at := NULL;
  ELSIF coalesce(current_setting('mgp.budget_rpc', true), '') <> '1' THEN
    -- status / version / saved_* only change through mgp_budget_save / _reopen
    IF OLD.status = 'saved' THEN
      RAISE EXCEPTION 'This budget allocation is saved. Reopen it to make changes.';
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
DROP TRIGGER IF EXISTS mgp_budget_alloc_before_trg ON public.mgp_budget_allocations;
CREATE TRIGGER mgp_budget_alloc_before_trg BEFORE INSERT OR UPDATE ON public.mgp_budget_allocations
  FOR EACH ROW EXECUTE FUNCTION public.mgp_budget_alloc_before();

-- Lines and quotations: block changes while the parent allocation is saved.
CREATE OR REPLACE FUNCTION public.mgp_budget_child_before()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  st text;
  alloc uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.allocation_id ELSE NEW.allocation_id END;
BEGIN
  SELECT a.status INTO st FROM public.mgp_budget_allocations a WHERE a.id = alloc;
  -- st IS NULL: the allocation itself is being deleted (cascade) — allow.
  IF st = 'saved' THEN
    RAISE EXCEPTION 'This budget allocation is saved. Reopen it to make changes.';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.allocation_id <> OLD.allocation_id THEN
    RAISE EXCEPTION 'Rows cannot move between budget allocations.';
  END IF;
  IF TG_TABLE_NAME = 'mgp_quotations' AND TG_OP = 'INSERT' THEN
    NEW.created_by := coalesce(public.mgp_current_user_id(), NEW.created_by);
  END IF;
  NEW.updated_by := coalesce(public.mgp_current_user_id(), NEW.updated_by);
  NEW.updated_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mgp_budget_lines_before_trg ON public.mgp_budget_lines;
CREATE TRIGGER mgp_budget_lines_before_trg BEFORE INSERT OR UPDATE OR DELETE ON public.mgp_budget_lines
  FOR EACH ROW EXECUTE FUNCTION public.mgp_budget_child_before();
DROP TRIGGER IF EXISTS mgp_quotations_before_trg ON public.mgp_quotations;
CREATE TRIGGER mgp_quotations_before_trg BEFORE INSERT OR UPDATE OR DELETE ON public.mgp_quotations
  FOR EACH ROW EXECUTE FUNCTION public.mgp_budget_child_before();

-- ---------- Save / reopen ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mgp_budget_save(p_allocation_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  a public.mgp_budget_allocations;
  uid uuid := public.mgp_current_user_id();
BEGIN
  IF NOT public.mgp_can_edit() THEN
    RAISE EXCEPTION 'Not allowed';
  END IF;
  SELECT * INTO a FROM public.mgp_budget_allocations WHERE id = p_allocation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Budget allocation not found';
  END IF;
  IF a.status = 'saved' THEN
    RETURN a.version;
  END IF;

  PERFORM set_config('mgp.budget_rpc', '1', true);
  UPDATE public.mgp_budget_allocations
     SET status = 'saved', saved_by = uid, saved_at = now()
   WHERE id = p_allocation_id
   RETURNING * INTO a;
  PERFORM set_config('mgp.budget_rpc', '', true);

  INSERT INTO public.mgp_budget_versions (allocation_id, version, snapshot, saved_by, saved_at)
  VALUES (
    a.id, a.version,
    jsonb_build_object(
      'allocation', to_jsonb(a),
      'lines', coalesce((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.position, l.updated_at)
                           FROM public.mgp_budget_lines l WHERE l.allocation_id = a.id), '[]'::jsonb),
      'quotations', coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.created_at)
                                FROM public.mgp_quotations q WHERE q.allocation_id = a.id), '[]'::jsonb)
    ),
    uid, a.saved_at
  )
  ON CONFLICT (allocation_id, version) DO UPDATE
    SET snapshot = EXCLUDED.snapshot, saved_by = EXCLUDED.saved_by, saved_at = EXCLUDED.saved_at;
  RETURN a.version;
END $$;

CREATE OR REPLACE FUNCTION public.mgp_budget_reopen(p_allocation_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  a public.mgp_budget_allocations;
BEGIN
  IF NOT public.mgp_can_edit() THEN
    RAISE EXCEPTION 'Not allowed';
  END IF;
  SELECT * INTO a FROM public.mgp_budget_allocations WHERE id = p_allocation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Budget allocation not found';
  END IF;
  IF a.status = 'draft' THEN
    RETURN a.version;
  END IF;
  PERFORM set_config('mgp.budget_rpc', '1', true);
  UPDATE public.mgp_budget_allocations
     SET status = 'draft', version = a.version + 1, saved_by = NULL, saved_at = NULL
   WHERE id = p_allocation_id
   RETURNING * INTO a;
  PERFORM set_config('mgp.budget_rpc', '', true);
  RETURN a.version;
END $$;

REVOKE ALL ON FUNCTION public.mgp_budget_save(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mgp_budget_reopen(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mgp_budget_save(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mgp_budget_reopen(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.mgp_budget_alloc_before() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mgp_budget_child_before() FROM PUBLIC, anon, authenticated;

-- ---------- Storage: uploaded quotations ------------------------------------------
-- Path: {allocation_id}/{uuid}.{ext}
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('mgp-quotations', 'mgp-quotations', false, 20971520,
        ARRAY['application/pdf','image/jpeg','image/png','image/webp']::text[])
ON CONFLICT (id) DO NOTHING;

CREATE POLICY mgp_quotations_obj_select ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'mgp-quotations' AND (SELECT public.mgp_is_member()));
CREATE POLICY mgp_quotations_obj_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'mgp-quotations' AND (SELECT public.mgp_can_edit()));
CREATE POLICY mgp_quotations_obj_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'mgp-quotations' AND (SELECT public.mgp_can_edit()));

-- ---------- Realtime ---------------------------------------------------------------
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.mgp_budget_allocations;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.mgp_budget_lines;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.mgp_quotations;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.mgp_budget_versions;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
