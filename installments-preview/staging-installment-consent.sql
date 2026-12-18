begin;
alter table public.website_installment_plans add column consent_at timestamptz, add column consent_version text, add column quoted_grace_hours integer check(quoted_grace_hours between 24 and 336);
commit;
