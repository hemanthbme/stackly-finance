WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY household_id, budget_type, member_id
      ORDER BY created_at DESC, id DESC
    ) AS position
  FROM public.budgets
  WHERE is_active
)
UPDATE public.budgets AS budget
SET is_active = FALSE
FROM ranked
WHERE budget.id = ranked.id
  AND ranked.position > 1;

CREATE UNIQUE INDEX budgets_one_active_per_scope_idx
ON public.budgets (
  household_id,
  budget_type,
  (COALESCE(member_id, '00000000-0000-0000-0000-000000000000'::uuid))
)
WHERE is_active;

CREATE OR REPLACE FUNCTION public.replace_budget(
  _household_id uuid,
  _name text,
  _budget_type public.budget_type,
  _member_id uuid,
  _period public.budget_period,
  _daily_limit numeric
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _new_budget_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_household_owner(_household_id) THEN
    RAISE EXCEPTION 'Only a household owner can replace a budget';
  END IF;

  IF _name IS NULL OR btrim(_name) = '' THEN
    RAISE EXCEPTION 'Budget name is required';
  END IF;

  IF _daily_limit IS NULL OR _daily_limit <= 0 OR _daily_limit = 'NaN'::numeric THEN
    RAISE EXCEPTION 'Budget limit must be greater than zero';
  END IF;

  IF _budget_type = 'combined' AND _member_id IS NOT NULL THEN
    RAISE EXCEPTION 'A combined budget cannot belong to one member';
  END IF;

  IF _budget_type = 'individual' THEN
    IF _member_id IS NULL OR NOT EXISTS (
      SELECT 1
      FROM public.household_members
      WHERE id = _member_id
        AND household_id = _household_id
    ) THEN
      RAISE EXCEPTION 'Choose a member of this household';
    END IF;
  END IF;

  PERFORM 1
  FROM public.households
  WHERE id = _household_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Household not found';
  END IF;

  UPDATE public.budgets
  SET is_active = FALSE
  WHERE household_id = _household_id
    AND budget_type = _budget_type
    AND member_id IS NOT DISTINCT FROM _member_id
    AND is_active;

  INSERT INTO public.budgets (
    household_id,
    name,
    budget_type,
    member_id,
    daily_limit,
    period,
    is_active,
    created_by
  ) VALUES (
    _household_id,
    btrim(_name),
    _budget_type,
    _member_id,
    _daily_limit,
    _period,
    TRUE,
    auth.uid()
  )
  RETURNING id INTO _new_budget_id;

  RETURN _new_budget_id;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_budget(uuid, text, public.budget_type, uuid, public.budget_period, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replace_budget(uuid, text, public.budget_type, uuid, public.budget_period, numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION public.replace_budget(uuid, text, public.budget_type, uuid, public.budget_period, numeric) TO service_role;