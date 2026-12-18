-- Additive installment ledger. Does not alter any existing payment, access or subscription table.
-- No production deployment until webhook, schedule, and entitlement tests pass.
begin;
create table public.website_installment_settings (
 singleton boolean primary key default true check(singleton),
 grace_hours integer not null default 72 check(grace_hours between 24 and 336),
 checkout_enabled boolean not null default false,
 updated_at timestamptz not null default now()
);
insert into public.website_installment_settings(singleton) values(true);
create table public.website_installment_plans (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id),
 package_key text not null check(package_key in ('simulator','executive','ultra','ultimate','osce')),
 total_cents integer not null check(total_cents > 2),
 currency text not null default 'cad' check(currency='cad'),
 stripe_checkout_session_id text unique,
 stripe_subscription_id text unique,
 stripe_schedule_id text unique,
 original_price_id text not null,
 access_expires_at timestamptz,
 risk_hold boolean not null default false,
 created_at timestamptz not null default now(),
 check(access_expires_at is null or access_expires_at>created_at)
);
create table public.website_installment_invoices (
 plan_id uuid not null references public.website_installment_plans(id),
 installment_number smallint not null check(installment_number between 1 and 3),
 expected_cents integer not null check(expected_cents > 0),
 due_at timestamptz not null,
 stripe_invoice_id text unique,
 paid_at timestamptz,
 primary key(plan_id,installment_number)
);
create table public.website_installment_event_receipts (
 stripe_event_id text primary key,
 received_at timestamptz not null default now()
);
create table public.website_installment_notification_outbox (
 plan_id uuid not null,
 installment_number smallint not null,
 kind text not null check(kind in ('failed','retry','warning','suspended','recovered','completed')),
 due_at timestamptz not null,
 sent_at timestamptz,
 primary key(plan_id,installment_number,kind),
 foreign key(plan_id,installment_number) references public.website_installment_invoices(plan_id,installment_number)
);
alter table public.website_installment_settings enable row level security;
alter table public.website_installment_plans enable row level security;
alter table public.website_installment_invoices enable row level security;
alter table public.website_installment_event_receipts enable row level security;
alter table public.website_installment_notification_outbox enable row level security;
revoke all on public.website_installment_settings, public.website_installment_plans, public.website_installment_invoices, public.website_installment_event_receipts, public.website_installment_notification_outbox from public,anon,authenticated;
grant select on public.website_installment_plans, public.website_installment_invoices to authenticated;
create policy website_installment_plan_owner on public.website_installment_plans for select to authenticated using ((select auth.uid())=user_id);
create policy website_installment_invoice_owner on public.website_installment_invoices for select to authenticated using (exists(select 1 from public.website_installment_plans p where p.id=plan_id and p.user_id=(select auth.uid())));
grant all on public.website_installment_settings, public.website_installment_plans, public.website_installment_invoices, public.website_installment_event_receipts, public.website_installment_notification_outbox to service_role;
-- Pure function; server access checks must call this or enforce equivalent predicates.
create function public.website_installment_access_state(p_first_paid boolean,p_paid_count integer,p_earliest_unpaid_due timestamptz,p_expiry timestamptz,p_risk_hold boolean,p_grace_hours integer,p_now timestamptz)
returns text language sql immutable security invoker set search_path='' as $$
 select case when p_risk_hold is distinct from false then 'review'
 when p_first_paid is distinct from true then 'awaiting_first_payment'
 when p_expiry is null or p_now is null or p_now>=p_expiry then 'expired'
 when p_paid_count=3 then 'fully_paid'
 when p_earliest_unpaid_due is null or p_grace_hours is null or p_grace_hours not between 24 and 336 then 'review'
 when p_now>=p_earliest_unpaid_due+make_interval(hours=>p_grace_hours) then 'suspended'
 when p_now>=p_earliest_unpaid_due then 'grace_period'
 else 'active' end
$$;
revoke execute on function public.website_installment_access_state(boolean,integer,timestamptz,timestamptz,boolean,integer,timestamptz) from public,anon,authenticated;
grant execute on function public.website_installment_access_state(boolean,integer,timestamptz,timestamptz,boolean,integer,timestamptz) to service_role;
commit;
