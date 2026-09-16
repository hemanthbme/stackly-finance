CREATE TABLE public.import_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  name text NOT NULL,
  format text NOT NULL CHECK (format IN ('csv','ofx')),
  header_fingerprint text,
  account_id uuid REFERENCES public.accounts(id) ON DELETE SET NULL,
  default_member_id uuid REFERENCES public.household_members(id) ON DELETE SET NULL,
  column_map jsonb NOT NULL DEFAULT '{}'::jsonb,
  date_format text,
  amount_sign text CHECK (amount_sign IN ('negative_is_spend','positive_is_spend','debit_credit_columns')),
  created_by uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX import_profiles_fingerprint_uniq ON public.import_profiles(household_id, header_fingerprint) WHERE header_fingerprint IS NOT NULL;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.import_profiles TO authenticated;
GRANT ALL ON public.import_profiles TO service_role;
ALTER TABLE public.import_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "members view import profiles" ON public.import_profiles FOR SELECT TO authenticated USING (public.is_household_member(household_id));
CREATE POLICY "members add import profiles" ON public.import_profiles FOR INSERT TO authenticated WITH CHECK (public.is_household_member(household_id) AND created_by = auth.uid());
CREATE POLICY "members update import profiles" ON public.import_profiles FOR UPDATE TO authenticated USING (public.is_household_member(household_id)) WITH CHECK (public.is_household_member(household_id));
CREATE POLICY "members delete own import profiles" ON public.import_profiles FOR DELETE TO authenticated USING (public.is_household_member(household_id) AND created_by = auth.uid());

CREATE TABLE public.import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  profile_id uuid REFERENCES public.import_profiles(id) ON DELETE SET NULL,
  file_name text NOT NULL,
  format text NOT NULL,
  account_id uuid REFERENCES public.accounts(id) ON DELETE SET NULL,
  rows_parsed int NOT NULL DEFAULT 0,
  rows_imported int NOT NULL DEFAULT 0,
  rows_skipped_duplicate int NOT NULL DEFAULT 0,
  rows_skipped_transfer int NOT NULL DEFAULT 0,
  statement_balance numeric,
  statement_balance_date date,
  status text NOT NULL DEFAULT 'committed' CHECK (status IN ('committed','undone')),
  created_by uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.import_batches TO authenticated;
GRANT ALL ON public.import_batches TO service_role;
ALTER TABLE public.import_batches ENABLE ROW LEVEL SECURITY;
CREATE POLICY "members view import batches" ON public.import_batches FOR SELECT TO authenticated USING (public.is_household_member(household_id));
CREATE POLICY "members add import batches" ON public.import_batches FOR INSERT TO authenticated WITH CHECK (public.is_household_member(household_id) AND created_by = auth.uid());
CREATE POLICY "members update import batches" ON public.import_batches FOR UPDATE TO authenticated USING (public.is_household_member(household_id)) WITH CHECK (public.is_household_member(household_id));
CREATE POLICY "members delete own import batches" ON public.import_batches FOR DELETE TO authenticated USING (public.is_household_member(household_id) AND created_by = auth.uid());

CREATE TABLE public.merchant_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  merchant_key text NOT NULL,
  category public.spending_category NOT NULL,
  custom_category_id uuid REFERENCES public.transaction_categories(id) ON DELETE SET NULL,
  is_fixed boolean NOT NULL DEFAULT false,
  member_id uuid REFERENCES public.household_members(id) ON DELETE SET NULL,
  hit_count int NOT NULL DEFAULT 0,
  created_by uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, merchant_key)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.merchant_rules TO authenticated;
GRANT ALL ON public.merchant_rules TO service_role;
ALTER TABLE public.merchant_rules ENABLE ROW LEVEL SECURITY;
CREATE POLICY "members view merchant rules" ON public.merchant_rules FOR SELECT TO authenticated USING (public.is_household_member(household_id));
CREATE POLICY "members add merchant rules" ON public.merchant_rules FOR INSERT TO authenticated WITH CHECK (public.is_household_member(household_id) AND created_by = auth.uid());
CREATE POLICY "members update merchant rules" ON public.merchant_rules FOR UPDATE TO authenticated USING (public.is_household_member(household_id)) WITH CHECK (public.is_household_member(household_id));
CREATE POLICY "members delete merchant rules" ON public.merchant_rules FOR DELETE TO authenticated USING (public.is_household_member(household_id));

ALTER TABLE public.spending_entries
  ADD COLUMN import_batch_id uuid REFERENCES public.import_batches(id) ON DELETE SET NULL,
  ADD COLUMN source_hash text,
  ADD COLUMN raw_description text,
  ADD COLUMN source text DEFAULT 'manual';
CREATE UNIQUE INDEX spending_entries_source_hash_uniq ON public.spending_entries(household_id, source_hash) WHERE source_hash IS NOT NULL;
CREATE INDEX spending_entries_import_batch_idx ON public.spending_entries(import_batch_id);