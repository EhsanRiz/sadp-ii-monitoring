-- =============================================================================
-- 500 — Budget allocation versions: SADP approval flow
--
--   draft ──save──▶ saved ──submit──▶ submitted ──decision──▶ approved
--     ▲                                                └────▶ returned
--     └──────────── reopen (reason required) ◀── saved / submitted / approved / returned
--
-- Each saved version keeps its own row in mgp_budget_versions (snapshot taken
-- at save) and now also its life: submitted date, SADP decision + date, SADP
-- comments, and the reason it was started (reopen_reason).
-- Anything but 'draft' is locked.
-- =============================================================================

-- ---------- Allocation ------------------------------------------------------------
ALTER TABLE public.mgp_budget_allocations DROP CONSTRAINT IF EXISTS mgp_budget_allocations_status_check;
ALTER TABLE public.mgp_budget_allocations
  ADD CONSTRAINT mgp_budget_allocations_status_check
  CHECK (status IN ('draft','saved','submitted','approved','returned'));

ALTER TABLE public.mgp_budget_allocations
  ADD COLUMN IF NOT EXISTS submitted_on   date,
  ADD COLUMN IF NOT EXISTS decision_on    date,
  ADD COLUMN IF NOT EXISTS sadp_comments  text,
  ADD COLUMN IF NOT EXISTS reopen_reason  text,   -- why the current version was started
  ADD COLUMN IF NOT EXISTS status_by      uuid REFERENCES public.mgp_users(id),
  ADD COLUMN IF NOT EXISTS status_at      timestamptz;
CREATE INDEX IF NOT EXISTS mgp_budget_alloc_status_by_idx ON public.mgp_budget_allocations(status_by);

-- ---------- Versions ----------------------------------------------------------------
ALTER TABLE public.mgp_budget_versions
  ADD COLUMN IF NOT EXISTS status        text NOT NULL DEFAULT 'saved'
                           CHECK (status IN ('saved','submitted','approved','returned')),
  ADD COLUMN IF NOT EXISTS submitted_on  date,
  ADD COLUMN IF NOT EXISTS decision_on   date,
  ADD COLUMN IF NOT EXISTS sadp_comments text,
  ADD COLUMN IF NOT EXISTS reopen_reason text,
  ADD COLUMN IF NOT EXISTS status_by     uuid REFERENCES public.mgp_users(id),
  ADD COLUMN IF NOT EXISTS status_at     timestamptz;
CREATE INDEX IF NOT EXISTS mgp_budget_versions_status_by_idx ON public.mgp_budget_versions(status_by);

-- ---------- Lock: everything but draft ----------------------------------------------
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
    NEW.submitted_on := NULL;
    NEW.decision_on := NULL;
    NEW.sadp_comments := NULL;
    NEW.reopen_reason := NULL;
  ELSIF coalesce(current_setting('mgp.budget_rpc', true), '') <> '1' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'This budget allocation is locked (%). Reopen it to make changes.', OLD.status;
    END IF;
    NEW.status := OLD.status;
    NEW.version := OLD.version;
    NEW.saved_by := OLD.saved_by;
    NEW.saved_at := OLD.saved_at;
    NEW.submitted_on := OLD.submitted_on;
    NEW.decision_on := OLD.decision_on;
    NEW.sadp_comments := OLD.sadp_comments;
    NEW.reopen_reason := OLD.reopen_reason;
    NEW.status_by := OLD.status_by;
    NEW.status_at := OLD.status_at;
  END IF;
  NEW.updated_by := coalesce(public.mgp_current_user_id(), NEW.updated_by);
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.mgp_budget_child_before()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  st text;
  alloc uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.allocation_id ELSE NEW.allocation_id END;
  maint boolean := coalesce(current_setting('mgp.budget_rpc', true), '') = '1';
BEGIN
  SELECT a.status INTO st FROM public.mgp_budget_allocations a WHERE a.id = alloc;
  IF st IS NOT NULL AND st <> 'draft' AND NOT maint THEN
    RAISE EXCEPTION 'This budget allocation is locked (%). Reopen it to make changes.', st;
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
  IF NOT maint THEN
    NEW.updated_by := coalesce(public.mgp_current_user_id(), NEW.updated_by);
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END $$;

-- ---------- Save (draft → saved) — now records the reopen reason on the version -----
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
  IF a.status <> 'draft' THEN
    RETURN a.version;
  END IF;

  PERFORM set_config('mgp.budget_rpc', '1', true);
  UPDATE public.mgp_budget_allocations
     SET status = 'saved', saved_by = uid, saved_at = now(), status_by = uid, status_at = now(),
         submitted_on = NULL, decision_on = NULL, sadp_comments = NULL
   WHERE id = p_allocation_id
   RETURNING * INTO a;
  PERFORM set_config('mgp.budget_rpc', '', true);

  INSERT INTO public.mgp_budget_versions (allocation_id, version, snapshot, saved_by, saved_at, status, reopen_reason, status_by, status_at)
  VALUES (
    a.id, a.version,
    jsonb_build_object(
      'allocation', to_jsonb(a),
      'lines', coalesce((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.position, l.updated_at)
                           FROM public.mgp_budget_lines l WHERE l.allocation_id = a.id), '[]'::jsonb),
      'quotations', coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.created_at)
                                FROM public.mgp_quotations q WHERE q.allocation_id = a.id), '[]'::jsonb)
    ),
    uid, a.saved_at, 'saved', a.reopen_reason, uid, now()
  )
  ON CONFLICT (allocation_id, version) DO UPDATE
    SET snapshot = EXCLUDED.snapshot, saved_by = EXCLUDED.saved_by, saved_at = EXCLUDED.saved_at,
        status = 'saved', submitted_on = NULL, decision_on = NULL, sadp_comments = NULL,
        reopen_reason = EXCLUDED.reopen_reason, status_by = EXCLUDED.status_by, status_at = EXCLUDED.status_at;
  RETURN a.version;
END $$;

-- ---------- Submit to SADP (saved → submitted) ----------------------------------------
CREATE OR REPLACE FUNCTION public.mgp_budget_submit(p_allocation_id uuid, p_date date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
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
  IF a.status <> 'saved' THEN
    RAISE EXCEPTION 'Only a saved allocation can be submitted (this one is %).', a.status;
  END IF;
  IF p_date IS NULL OR p_date > current_date THEN
    RAISE EXCEPTION 'Enter the date it was submitted (not in the future).';
  END IF;
  PERFORM set_config('mgp.budget_rpc', '1', true);
  UPDATE public.mgp_budget_allocations
     SET status = 'submitted', submitted_on = p_date, status_by = uid, status_at = now()
   WHERE id = p_allocation_id;
  PERFORM set_config('mgp.budget_rpc', '', true);
  UPDATE public.mgp_budget_versions
     SET status = 'submitted', submitted_on = p_date, status_by = uid, status_at = now()
   WHERE allocation_id = p_allocation_id AND version = a.version;
END $$;

-- ---------- SADP decision (submitted → approved / returned) ---------------------------
CREATE OR REPLACE FUNCTION public.mgp_budget_decision(p_allocation_id uuid, p_decision text, p_date date, p_comments text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  a public.mgp_budget_allocations;
  uid uuid := public.mgp_current_user_id();
BEGIN
  IF NOT public.mgp_can_edit() THEN
    RAISE EXCEPTION 'Not allowed';
  END IF;
  IF p_decision NOT IN ('approved','returned') THEN
    RAISE EXCEPTION 'Decision must be approved or returned';
  END IF;
  SELECT * INTO a FROM public.mgp_budget_allocations WHERE id = p_allocation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Budget allocation not found';
  END IF;
  IF a.status <> 'submitted' THEN
    RAISE EXCEPTION 'Record a decision only after submitting to SADP (this one is %).', a.status;
  END IF;
  IF p_date IS NULL OR p_date > current_date OR p_date < a.submitted_on THEN
    RAISE EXCEPTION 'Enter the decision date (on or after the submission date, not in the future).';
  END IF;
  IF p_decision = 'returned' AND coalesce(btrim(p_comments), '') = '' THEN
    RAISE EXCEPTION 'Enter SADP''s comments for a returned allocation.';
  END IF;
  PERFORM set_config('mgp.budget_rpc', '1', true);
  UPDATE public.mgp_budget_allocations
     SET status = p_decision, decision_on = p_date, sadp_comments = nullif(btrim(p_comments), ''),
         status_by = uid, status_at = now()
   WHERE id = p_allocation_id;
  PERFORM set_config('mgp.budget_rpc', '', true);
  UPDATE public.mgp_budget_versions
     SET status = p_decision, decision_on = p_date, sadp_comments = nullif(btrim(p_comments), ''),
         status_by = uid, status_at = now()
   WHERE allocation_id = p_allocation_id AND version = a.version;
END $$;

-- ---------- Reopen (any locked state → draft vN+1), reason required --------------------
DROP FUNCTION IF EXISTS public.mgp_budget_reopen(uuid);
CREATE OR REPLACE FUNCTION public.mgp_budget_reopen(p_allocation_id uuid, p_reason text DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  a public.mgp_budget_allocations;
  uid uuid := public.mgp_current_user_id();
BEGIN
  IF NOT public.mgp_can_edit() THEN
    RAISE EXCEPTION 'Not allowed';
  END IF;
  IF coalesce(btrim(p_reason), '') = '' THEN
    RAISE EXCEPTION 'Give a reason for reopening (e.g. the SADP query being addressed).';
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
     SET status = 'draft', version = a.version + 1, saved_by = NULL, saved_at = NULL,
         submitted_on = NULL, decision_on = NULL, sadp_comments = NULL,
         reopen_reason = btrim(p_reason), status_by = uid, status_at = now()
   WHERE id = p_allocation_id
   RETURNING * INTO a;
  PERFORM set_config('mgp.budget_rpc', '', true);
  RETURN a.version;
END $$;

REVOKE ALL ON FUNCTION public.mgp_budget_reopen(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mgp_budget_submit(uuid, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mgp_budget_decision(uuid, text, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mgp_budget_reopen(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mgp_budget_submit(uuid, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mgp_budget_decision(uuid, text, date, text) TO authenticated;

-- ---------- Existing data -------------------------------------------------------------
-- Versions saved before this migration: status 'saved' (column default) is right.
