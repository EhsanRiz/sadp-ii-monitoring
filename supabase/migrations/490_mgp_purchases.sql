-- =============================================================================
-- 490 — Purchases: categories, quantities and a supplier register
--
--  * mgp_budget_lines gets category / quantity / unit. A category is guessed
--    from the item name when none is set (mgp_budget_guess_category) — people
--    can change it.
--  * mgp_suppliers: one row per supplier, with alias keys for other spellings.
--    Every quotation is linked to a supplier automatically by name
--    (mgp_supplier_key normalises "Super Hardware & Furniture (Pty) Ltd" →
--    "superhardwareandfurniture"); admins merge duplicates with
--    mgp_supplier_merge().
--  * Admin maintenance (backfill, merge) may touch rows of saved allocations;
--    the lock trigger lets those through when mgp.budget_rpc = '1'.
-- =============================================================================

-- ---------- Budget line: category / quantity / unit ---------------------------
ALTER TABLE public.mgp_budget_lines
  ADD COLUMN IF NOT EXISTS category text
    CHECK (category IN ('structure','livestock','feed','water','equipment','shade_net','transport','labour','other')),
  ADD COLUMN IF NOT EXISTS quantity numeric(14,2) CHECK (quantity IS NULL OR quantity > 0),
  ADD COLUMN IF NOT EXISTS unit text;

CREATE OR REPLACE FUNCTION public.mgp_budget_guess_category(p_item text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN t IS NULL OR t = '' THEN NULL
    WHEN t ~ '(transport|truck|delivery|freight|haulage|logistic)' THEN 'transport'
    WHEN t ~ '(labou?r|workmanship|wages|artisan|builder)' THEN 'labour'
    WHEN t ~ '(shade ?net|tunnel|greenhouse|green house|plastic cover)' THEN 'shade_net'
    WHEN t ~ '(borehole|bore hole|water|tank|irrigat|drip|jojo|pipe)' THEN 'water'
    WHEN t ~ '(structure|material|brick|sand|cement|timber|roof|fenc|poles|hardware|building|stand|kraal|pen|house|shed)' THEN 'structure'
    WHEN t ~ '(pellet|\mfeeds?\M|mash|input|fertili|chemical|vaccin|medic|drug|lick|fodder|hay|seed[^l])' THEN 'feed'
    WHEN t ~ '(feeder|drinker|drinking|equipment|tool|pump|incubator|machine|generator|solar|scale|crate|tray|heater|brooder)' THEN 'equipment'
    WHEN t ~ '(chick|broiler|layer|pig|piglet|sow|boar|sheep|ewe|ram|goat|cattle|cow|heifer|bull|rabbit|fish|fingerling|seedling|livestock|animal)' THEN 'livestock'
    ELSE NULL
  END
  FROM (SELECT lower(coalesce(p_item, '')) || ' ' AS t) x
$$;

-- ---------- Suppliers ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mgp_supplier_key(p_name text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT nullif(
    regexp_replace(
      regexp_replace(
        regexp_replace(lower(coalesce(p_name, '')), '\(.*?\)|\mt/a\M.*$', '', 'g'),  -- drop "(Pty) Ltd", "t/a …"
        '\m(pty|ltd|limited|co|company|the|and)\M|&', '', 'g'),
      '[^a-z0-9]', '', 'g'),
    '')
$$;

CREATE TABLE IF NOT EXISTS public.mgp_suppliers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  key         text NOT NULL UNIQUE,
  alias_keys  text[] NOT NULL DEFAULT '{}',
  aliases     text[] NOT NULL DEFAULT '{}',
  phone       text,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mgp_suppliers ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS mgp_suppliers_alias_keys_idx ON public.mgp_suppliers USING gin (alias_keys);

CREATE POLICY mgp_suppliers_select ON public.mgp_suppliers FOR SELECT TO authenticated
  USING ((SELECT public.mgp_is_member()));
CREATE POLICY mgp_suppliers_update ON public.mgp_suppliers FOR UPDATE TO authenticated
  USING ((SELECT public.mgp_can_edit())) WITH CHECK ((SELECT public.mgp_can_edit()));
-- inserts happen through the quotation trigger; merges/deletes through mgp_supplier_merge()

ALTER TABLE public.mgp_quotations
  ADD COLUMN IF NOT EXISTS supplier_id uuid REFERENCES public.mgp_suppliers(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS mgp_quotations_supplier_idx ON public.mgp_quotations(supplier_id);

-- Find (or create) the supplier for a name.
CREATE OR REPLACE FUNCTION public.mgp_supplier_for(p_name text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  k text := public.mgp_supplier_key(p_name);
  sid uuid;
BEGIN
  IF k IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT id INTO sid FROM public.mgp_suppliers WHERE key = k OR k = ANY (alias_keys) LIMIT 1;
  IF sid IS NULL THEN
    INSERT INTO public.mgp_suppliers (name, key) VALUES (btrim(p_name), k)
    ON CONFLICT (key) DO UPDATE SET updated_at = now()
    RETURNING id INTO sid;
  END IF;
  RETURN sid;
END $$;
REVOKE ALL ON FUNCTION public.mgp_supplier_for(text) FROM PUBLIC, anon, authenticated;

-- ---------- Lock trigger: let admin maintenance through ----------------------------
CREATE OR REPLACE FUNCTION public.mgp_budget_child_before()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  st text;
  alloc uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.allocation_id ELSE NEW.allocation_id END;
  maint boolean := coalesce(current_setting('mgp.budget_rpc', true), '') = '1';
BEGIN
  SELECT a.status INTO st FROM public.mgp_budget_allocations a WHERE a.id = alloc;
  IF st = 'saved' AND NOT maint THEN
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
  IF NOT maint THEN
    NEW.updated_by := coalesce(public.mgp_current_user_id(), NEW.updated_by);
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END $$;

-- Lines: guess a category when none is set.
CREATE OR REPLACE FUNCTION public.mgp_budget_line_category()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NEW.category IS NULL THEN
    NEW.category := public.mgp_budget_guess_category(NEW.item);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mgp_budget_line_category_trg ON public.mgp_budget_lines;
CREATE TRIGGER mgp_budget_line_category_trg BEFORE INSERT OR UPDATE OF item, category ON public.mgp_budget_lines
  FOR EACH ROW EXECUTE FUNCTION public.mgp_budget_line_category();

-- Quotations: link to the supplier register whenever the supplier name changes.
CREATE OR REPLACE FUNCTION public.mgp_quotation_supplier()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.supplier IS DISTINCT FROM OLD.supplier OR NEW.supplier_id IS NULL THEN
    NEW.supplier_id := public.mgp_supplier_for(NEW.supplier);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mgp_quotation_supplier_trg ON public.mgp_quotations;
CREATE TRIGGER mgp_quotation_supplier_trg BEFORE INSERT OR UPDATE ON public.mgp_quotations
  FOR EACH ROW EXECUTE FUNCTION public.mgp_quotation_supplier();

REVOKE ALL ON FUNCTION public.mgp_budget_line_category() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mgp_quotation_supplier() FROM PUBLIC, anon, authenticated;

-- ---------- Merge duplicate suppliers (admin) --------------------------------------
CREATE OR REPLACE FUNCTION public.mgp_supplier_merge(p_keep uuid, p_drop uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  d public.mgp_suppliers;
BEGIN
  IF NOT public.mgp_is_admin() THEN
    RAISE EXCEPTION 'Only admins can merge suppliers';
  END IF;
  IF p_keep = p_drop THEN
    RETURN;
  END IF;
  SELECT * INTO d FROM public.mgp_suppliers WHERE id = p_drop;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.mgp_suppliers WHERE id = p_keep) THEN
    RAISE EXCEPTION 'Supplier not found';
  END IF;
  PERFORM set_config('mgp.budget_rpc', '1', true);
  UPDATE public.mgp_quotations SET supplier_id = p_keep WHERE supplier_id = p_drop;
  PERFORM set_config('mgp.budget_rpc', '', true);
  DELETE FROM public.mgp_suppliers WHERE id = p_drop;
  UPDATE public.mgp_suppliers s
     SET alias_keys = (SELECT array_agg(DISTINCT x) FROM unnest(s.alias_keys || d.alias_keys || d.key) x WHERE x <> s.key),
         aliases    = (SELECT array_agg(DISTINCT x) FROM unnest(s.aliases || d.aliases || d.name) x WHERE x <> s.name),
         updated_at = now()
   WHERE s.id = p_keep;
END $$;
REVOKE ALL ON FUNCTION public.mgp_supplier_merge(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mgp_supplier_merge(uuid, uuid) TO authenticated;

-- Likely duplicates (trigram similarity on the normalised key), for the merge screen.
CREATE OR REPLACE FUNCTION public.mgp_supplier_duplicates()
RETURNS TABLE (a uuid, b uuid, score real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions
AS $$
  SELECT s1.id, s2.id, similarity(s1.key, s2.key)
    FROM public.mgp_suppliers s1
    JOIN public.mgp_suppliers s2 ON s1.id < s2.id
   WHERE public.mgp_is_member()
     AND (similarity(s1.key, s2.key) >= 0.45 OR s1.key LIKE s2.key || '%' OR s2.key LIKE s1.key || '%')
   ORDER BY 3 DESC
$$;
REVOKE ALL ON FUNCTION public.mgp_supplier_duplicates() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mgp_supplier_duplicates() TO authenticated;

-- ---------- Backfill existing data -------------------------------------------------
DO $$
BEGIN
  PERFORM set_config('mgp.budget_rpc', '1', true);
  UPDATE public.mgp_budget_lines SET category = public.mgp_budget_guess_category(item) WHERE category IS NULL;
  UPDATE public.mgp_quotations SET supplier_id = public.mgp_supplier_for(supplier) WHERE supplier_id IS NULL AND supplier IS NOT NULL;
  PERFORM set_config('mgp.budget_rpc', '', true);
END $$;

DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.mgp_suppliers;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
