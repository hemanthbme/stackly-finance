ALTER TABLE public.weekly_snapshots ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual';
ALTER TABLE public.weekly_snapshots ADD CONSTRAINT weekly_snapshots_source_check CHECK (source IN ('manual','plaid'));
ALTER TABLE public.connected_institutions ADD COLUMN IF NOT EXISTS plaid_item_id text;
ALTER TABLE public.connected_institutions ADD COLUMN IF NOT EXISTS error_code text;
CREATE UNIQUE INDEX connected_institutions_item_unique ON public.connected_institutions(plaid_item_id) WHERE plaid_item_id IS NOT NULL;
ALTER TABLE public.connected_institutions ADD CONSTRAINT connected_institutions_id_household_unique UNIQUE(id,household_id);
ALTER TABLE public.accounts ADD CONSTRAINT accounts_id_household_unique UNIQUE(id,household_id);
ALTER TABLE public.connected_accounts ADD CONSTRAINT connected_accounts_external_unique UNIQUE(institution_id,external_account_id);
CREATE UNIQUE INDEX connected_accounts_stackly_unique ON public.connected_accounts(account_id) WHERE account_id IS NOT NULL;
ALTER TABLE public.connected_accounts ADD CONSTRAINT connected_accounts_institution_household_fk FOREIGN KEY(institution_id,household_id) REFERENCES public.connected_institutions(id,household_id);
ALTER TABLE public.connected_accounts ADD CONSTRAINT connected_accounts_account_household_fk FOREIGN KEY(account_id,household_id) REFERENCES public.accounts(id,household_id);
CREATE TABLE public.sync_log (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 household_id uuid NOT NULL REFERENCES public.households(id),
 institution_id uuid NOT NULL,
 started_at timestamptz NOT NULL DEFAULT now(),
 finished_at timestamptz,
 status text NOT NULL CHECK(status IN ('success','partial','failed')),
 accounts_synced integer NOT NULL DEFAULT 0,
 error_code text,
 error_message text,
 created_by uuid NOT NULL,
 FOREIGN KEY(institution_id,household_id) REFERENCES public.connected_institutions(id,household_id)
);
GRANT SELECT ON public.sync_log TO authenticated;
GRANT ALL ON public.sync_log TO service_role;
ALTER TABLE public.sync_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_log FORCE ROW LEVEL SECURITY;
CREATE POLICY "members view sync history" ON public.sync_log FOR SELECT TO authenticated USING(public.is_household_member(household_id));
ALTER TABLE public.connected_institutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connected_institutions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.connected_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connected_accounts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "institutions in own household" ON public.connected_institutions;
CREATE POLICY "members view institutions" ON public.connected_institutions FOR SELECT TO authenticated USING(public.is_household_member(household_id));
REVOKE ALL ON public.connected_institutions FROM PUBLIC,anon,authenticated;
GRANT SELECT(id,household_id,provider,institution_name,institution_id,status,last_synced_at,error_code,created_by,created_at) ON public.connected_institutions TO authenticated;
GRANT ALL ON public.connected_institutions TO service_role;
REVOKE INSERT,UPDATE,DELETE ON public.connected_accounts FROM anon,authenticated;
GRANT SELECT ON public.connected_accounts TO authenticated;
GRANT ALL ON public.connected_accounts TO service_role;
COMMENT ON COLUMN public.connected_institutions.access_token_ref IS 'Server-only versioned AES-256-GCM envelope: ciphertext, random IV, authentication tag, and key version. Never return to clients.';