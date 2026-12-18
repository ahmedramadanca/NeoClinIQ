alter table public.website_installment_plans
 add column if not exists consent_version text,
 add column if not exists quoted_grace_hours integer check (quoted_grace_hours between 24 and 336);
notify pgrst, 'reload schema';