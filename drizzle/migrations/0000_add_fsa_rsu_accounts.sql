ALTER TYPE public.account_category ADD VALUE IF NOT EXISTS 'fsa';
ALTER TYPE public.account_category ADD VALUE IF NOT EXISTS 'rsu';
ALTER TABLE public.accounts ADD COLUMN IF NOT EXISTS ticker text, ADD COLUMN IF NOT EXISTS use_by_date date;
ALTER TABLE public.weekly_snapshots ADD COLUMN IF NOT EXISTS share_count numeric, ADD COLUMN IF NOT EXISTS share_price numeric;