-- 530: staff tick "Approved" on each budget item once its supplier choice and
-- comment have been checked. Internal review marker only — not printed on the
-- SADP form.
ALTER TABLE public.mgp_budget_lines
  ADD COLUMN IF NOT EXISTS approved boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS approved_by_name text,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz;
