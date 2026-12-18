-- NeoClinIQ website installments: consolidated production migration.
-- Additive only; preserves existing payments/entitlements. checkout_enabled defaults false.
-- Apply AFTER 20261218050828 + 20261218095000 (or standalone on a fresh project:
-- this file creates every installment object idempotently). Registry rows are
-- inserted separately from verified live Stripe prices before enabling checkout.
begin;
create schema if not exists private;

-- Additive installment ledger. Does not alter any existing payment, access or subscription table.
-- No production deployment until webhook, schedule, and entitlement tests pass.
create table if not exists public.website_installment_settings (
 singleton boolean primary key default true check(singleton),
 grace_hours integer not null default 72 check(grace_hours between 24 and 336),
 checkout_enabled boolean not null default false,
 updated_at timestamptz not null default now()
);
insert into public.website_installment_settings(singleton,grace_hours,checkout_enabled) values(true,72,false) on conflict(singleton) do nothing;
create table if not exists public.website_installment_plans (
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
create table if not exists public.website_installment_invoices (
 plan_id uuid not null references public.website_installment_plans(id),
 installment_number smallint not null check(installment_number between 1 and 3),
 expected_cents integer not null check(expected_cents > 0),
 due_at timestamptz not null,
 stripe_invoice_id text unique,
 paid_at timestamptz,
 primary key(plan_id,installment_number)
);
create table if not exists public.website_installment_event_receipts (
 stripe_event_id text primary key,
 received_at timestamptz not null default now()
);
create table if not exists public.website_installment_notification_outbox (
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
drop policy if exists website_installment_plan_owner on public.website_installment_plans;
create policy website_installment_plan_owner on public.website_installment_plans for select to authenticated using ((select auth.uid())=user_id);
drop policy if exists website_installment_invoice_owner on public.website_installment_invoices;
create policy website_installment_invoice_owner on public.website_installment_invoices for select to authenticated using (exists(select 1 from public.website_installment_plans p where p.id=plan_id and p.user_id=(select auth.uid())));
grant all on public.website_installment_settings, public.website_installment_plans, public.website_installment_invoices, public.website_installment_event_receipts, public.website_installment_notification_outbox to service_role;
-- Pure function; server access checks must call this or enforce equivalent predicates.
create or replace function public.website_installment_access_state(p_first_paid boolean,p_paid_count integer,p_earliest_unpaid_due timestamptz,p_expiry timestamptz,p_risk_hold boolean,p_grace_hours integer,p_now timestamptz)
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

alter table public.website_installment_plans
 add column if not exists enrollment_payment_id uuid unique references public.website_payments(id),
 add column if not exists stripe_customer_id text,
 add column if not exists first_payment_intent_id text unique,
 add column if not exists plan_status text not null default 'pending' check(plan_status in ('pending','active','closed','needs_review')),
 add column if not exists confirmed_at timestamptz;
alter table public.website_installment_invoices add column if not exists stripe_payment_intent_id text unique;
create unique index if not exists website_installment_one_open_program on public.website_installment_plans(user_id,(case when package_key='osce' then 'osce' else 'mcq' end)) where plan_status in ('pending','active','needs_review');
alter table public.program_entitlements add column if not exists website_installment_plan_id uuid references public.website_installment_plans(id);
-- Current plan deadline is stored with the existing educational projection. The original
-- paid term remains intact. All three payments clear the installment cap.
create or replace function private.website_installment_cap(p_payment uuid) returns timestamptz
language sql stable set search_path='' as $$
 select case when p.risk_hold or p.plan_status not in ('active','closed') then '-infinity'::timestamptz
             when count(i.installment_number)<>3 or count(*) filter(where i.installment_number=1 and i.paid_at is not null)<>1 then '-infinity'::timestamptz
             when count(*) filter(where i.paid_at is not null)=3 then 'infinity'::timestamptz
             else min(i.due_at) filter(where i.paid_at is null)+make_interval(hours=>s.grace_hours) end
 from public.website_installment_plans p join public.website_installment_invoices i on i.plan_id=p.id
 cross join public.website_installment_settings s where p.enrollment_payment_id=p_payment and s.singleton
 group by p.id,p.risk_hold,p.plan_status,s.grace_hours
$$;
revoke execute on function private.website_installment_cap(uuid) from public,anon,authenticated;
grant execute on function private.website_installment_cap(uuid) to service_role;
-- Preserve original behavior for full-price enrollments (no installment cap).
create or replace function private.website_mcq_effective_end(t private.website_mcq_terms)
returns timestamptz language sql stable set search_path='' as $$
 select least(case when t.extension_used and private.website_mcq_tier_payment_valid(t.user_id,t.mcq_tier_extension_payment_id)
                   then t.expires_at else t.original_expires_at end,
              coalesce(private.website_installment_cap(t.mcq_tier_payment_id),'infinity'::timestamptz))
$$;
-- No discounted extension while installment debt remains, even if nearing expiry.
create or replace function public.website_mcq_tier_extension_cycle(p_user_id uuid,p_tier text)
returns uuid language sql stable security definer set search_path='' as $$
 select e.mcq_tier_payment_id from private.website_mcq_terms e
 where e.user_id=p_user_id and e.mcq_tier=p_tier and e.active
 and e.original_expires_at+interval '42 days'>=now() and e.extension_used is false
 and e.mcq_tier_extension_payment_id is null
 and private.website_mcq_tier_payment_valid(p_user_id,e.mcq_tier_payment_id)
 and not exists(select 1 from public.website_installment_plans p where p.enrollment_payment_id=e.mcq_tier_payment_id
 and (p.risk_hold or (select count(*) from public.website_installment_invoices i where i.plan_id=p.id and i.paid_at is not null)<>3))
$$;
-- Called after locking the plan and verifying Stripe receipt; never touches unrelated mobile entitlements.
create or replace function private.website_installment_project(p_id uuid) returns void language plpgsql set search_path='' as $$
declare p public.website_installment_plans%rowtype; deadline timestamptz;
begin
 select * into strict p from public.website_installment_plans where id=p_id;
 deadline:=least(p.access_expires_at,coalesce(private.website_installment_cap(p.enrollment_payment_id),'-infinity'::timestamptz));
 if p.package_key='osce' then
   update public.program_entitlements set expires_at=deadline,updated_at=now()
   where user_id=p.user_id and program='osce' and website_installment_plan_id=p.id and source='stripe_website_installment';
 else
   if exists(select 1 from private.website_mcq_terms t where t.user_id=p.user_id and t.mcq_tier_payment_id=p.enrollment_payment_id) then
     perform private.website_mcq_project_study_grant(p.user_id);
   end if;
 end if;
end $$;
revoke execute on function private.website_installment_project(uuid) from public,anon,authenticated;
-- Only service-role backend may reserve. A feature flag keeps staging unavailable to customers.
create or replace function public.website_installment_reserve(p_user uuid,p_package text) returns uuid language plpgsql security definer set search_path='' as $$
declare r public.website_installment_price_registry%rowtype; new_id uuid; program_key text;
begin
 if not exists(select 1 from public.website_installment_settings where singleton and checkout_enabled) then raise exception 'Installment checkout disabled';end if;
 select * into strict r from public.website_installment_price_registry where package_key=p_package;
 program_key:=case when p_package='osce' then 'osce' else 'mcq' end;
 perform pg_advisory_xact_lock(hashtextextended(p_user::text||':'||program_key,0));
 if exists(select 1 from public.website_installment_plans p where p.user_id=p_user and p.plan_status in ('pending','active','needs_review') and (case when p.package_key='osce' then 'osce' else 'mcq' end)=program_key)
 or (program_key='mcq' and public.website_mcq_initial_checkout_blocked(p_user))
 or exists(select 1 from public.program_entitlements e where e.user_id=p_user and e.program=program_key and e.active and (e.expires_at is null or e.expires_at>now())) then
 raise exception 'Existing enrollment or checkout';end if;
 insert into public.website_installment_plans(user_id,package_key,total_cents,original_price_id) values(p_user,p_package,r.total_cents,r.original_price_id) returning id into new_id;
 return new_id;
end $$;
revoke execute on function public.website_installment_reserve(uuid,text) from public,anon,authenticated;
grant execute on function public.website_installment_reserve(uuid,text) to service_role;
-- Atomic initial fulfillment, called ONLY after retrieving and verifying paid Stripe Checkout
-- and a successfully established two-phase schedule. Record ACTUAL partial payment.
create or replace function public.website_installment_activate(p_id uuid,p_session text,p_intent text,p_customer text,p_schedule text,p_actual_price text,p_amount integer,p_paid_at timestamptz,p_due2 timestamptz,p_due3 timestamptz)
returns uuid language plpgsql security definer set search_path='' as $$
declare p public.website_installment_plans%rowtype; r public.website_installment_price_registry%rowtype; program_key text; pay_id uuid; expiry timestamptz;
begin
 select * into strict p from public.website_installment_plans where id=p_id for update;
 select * into strict r from public.website_installment_price_registry where package_key=p.package_key;
 program_key:=case when p.package_key='osce' then 'osce' else 'mcq' end;
 perform pg_advisory_xact_lock(hashtextextended(p.user_id::text||':'||program_key,0));
 if p.enrollment_payment_id is not null then
  if p.stripe_checkout_session_id=p_session and p.first_payment_intent_id=p_intent and p.stripe_customer_id=p_customer and p.stripe_schedule_id=p_schedule then return p.enrollment_payment_id;end if;
  raise exception 'Installment identity conflict';
 end if;
 if p.plan_status<>'pending' or p.risk_hold or p.stripe_checkout_session_id is distinct from p_session
 or p.original_price_id<>r.original_price_id or p.total_cents<>r.total_cents or p_amount is distinct from p.total_cents/3
 or p_session !~ '^cs_(live|test)_[A-Za-z0-9]+$' or p_intent !~ '^pi_[A-Za-z0-9]+$'
 or p_customer !~ '^cus_[A-Za-z0-9]+$' or p_schedule !~ '^sub_sched_[A-Za-z0-9]+$' or p_actual_price !~ '^price_[A-Za-z0-9]+$'
 or p_paid_at is null or not isfinite(p_paid_at) or p_paid_at>now()+interval '60 seconds' or p_paid_at<p.created_at-interval '60 seconds'
 or p_due2 is null or p_due3 is null or not isfinite(p_due2) or not isfinite(p_due3) or p_due2<=p_paid_at or p_due3<=p_due2 then raise exception 'Invalid installment settlement';end if;
 if (program_key='mcq' and public.website_mcq_initial_checkout_blocked(p.user_id)) or
 exists(select 1 from public.program_entitlements e where e.user_id=p.user_id and e.program=program_key and e.active and (e.expires_at is null or e.expires_at>now())) then
 raise exception 'Conflicting existing access; payment requires reconciliation';
 end if;
 expiry:=p_paid_at+case when p.package_key='osce' then interval '16 weeks' else interval '4 months' end;
 insert into public.website_payments(user_id,program,purchase_type,stripe_checkout_session_id,stripe_payment_intent_id,stripe_price_id,amount_cents,currency,status,fulfilled_at,mcq_tier)
 values(p.user_id,program_key,'initial',p_session,p_intent,p_actual_price,p_amount,'cad','fulfilled',now(),case when program_key='mcq' then p.package_key else null end) returning id into pay_id;
 update public.website_installment_plans set enrollment_payment_id=pay_id,stripe_customer_id=p_customer,first_payment_intent_id=p_intent,stripe_schedule_id=p_schedule,access_expires_at=expiry,confirmed_at=p_paid_at,plan_status='active' where id=p.id;
 insert into public.website_installment_invoices(plan_id,installment_number,expected_cents,due_at,paid_at,stripe_payment_intent_id)
 values(p.id,1,p_amount,p_paid_at,p_paid_at,p_intent),(p.id,2,p_amount,p_due2,null,null),(p.id,3,p.total_cents-2*p_amount,p_due3,null,null);
 if program_key='mcq' then
  insert into private.website_mcq_terms(user_id,mcq_tier,active,expires_at,original_expires_at,mcq_tier_payment_id,updated_at)
  values(p.user_id,p.package_key,true,expiry,expiry,pay_id,now())
  on conflict(user_id) do update set mcq_tier=excluded.mcq_tier,active=true,expires_at=excluded.expires_at,original_expires_at=excluded.original_expires_at,mcq_tier_payment_id=excluded.mcq_tier_payment_id,extension_used=false,extension_paid_at=null,mcq_tier_extension_payment_id=null,updated_at=now();
 else
  insert into public.program_entitlements(user_id,program,active,expires_at,original_expires_at,source,website_installment_plan_id,updated_at)
  values(p.user_id,'osce',true,expiry,expiry,'stripe_website_installment',p.id,now())
  on conflict(user_id,program) do update set active=true,expires_at=excluded.expires_at,original_expires_at=excluded.original_expires_at,source=excluded.source,website_installment_plan_id=p.id,extension_used=false,extension_paid_at=null,extension_payment_id=null,updated_at=now();
 end if;
 perform private.website_installment_project(p.id);
 return pay_id;
end $$;
revoke execute on function public.website_installment_activate(uuid,text,text,text,text,text,integer,timestamptz,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.website_installment_activate(uuid,text,text,text,text,text,integer,timestamptz,timestamptz,timestamptz) to service_role;
-- Atomic renewal event. Stripe webhook must prove identity/amount and event authenticity before calling.
create or replace function public.website_installment_invoice_event(p_id uuid,p_number smallint,p_event text,p_invoice text,p_amount integer,p_paid_at timestamptz,p_intent text,p_subscription text)
returns text language plpgsql security definer set search_path='' as $$
declare p public.website_installment_plans%rowtype; i public.website_installment_invoices%rowtype; was_overdue boolean;
begin
 select * into strict p from public.website_installment_plans where id=p_id for update;
 select * into strict i from public.website_installment_invoices where plan_id=p_id and installment_number=p_number for update;
 if p.plan_status not in ('active','closed') or p.risk_hold or p_number not in (2,3) or p_amount is distinct from i.expected_cents or p_event !~ '^evt_[A-Za-z0-9]+$' or p_invoice !~ '^in_[A-Za-z0-9]+$' or p_subscription !~ '^sub_[A-Za-z0-9]+$' or (p.stripe_subscription_id is not null and p.stripe_subscription_id<>p_subscription) or (i.stripe_invoice_id is not null and i.stripe_invoice_id<>p_invoice) or (p_paid_at is not null and (p_intent is null or p_intent !~ '^pi_[A-Za-z0-9]+$' or p_paid_at<i.due_at-interval '60 seconds' or p_paid_at>now()+interval '60 seconds')) then raise exception 'Invalid renewal';end if;
 insert into public.website_installment_event_receipts(stripe_event_id) values(p_event) on conflict do nothing;
 if not found then return 'duplicate';end if;
 if i.paid_at is not null then return 'already_paid';end if;
 update public.website_installment_plans set stripe_subscription_id=p_subscription where id=p_id;
 update public.website_installment_invoices set stripe_invoice_id=p_invoice,paid_at=p_paid_at,stripe_payment_intent_id=p_intent where plan_id=p_id and installment_number=p_number;
 if p_paid_at is null then
  insert into public.website_installment_notification_outbox(plan_id,installment_number,kind,due_at) values(p_id,p_number,'failed',now()) on conflict do nothing;
  return 'failed';
 end if;
 if exists(select 1 from public.website_installment_notification_outbox n where n.plan_id=p_id and n.installment_number=p_number and n.kind='failed') then
  insert into public.website_installment_notification_outbox(plan_id,installment_number,kind,due_at) values(p_id,p_number,'recovered',now()) on conflict do nothing;
 end if;
 if not exists(select 1 from public.website_installment_invoices where plan_id=p_id and paid_at is null) then
  update public.website_installment_plans set plan_status='closed' where id=p_id;
  insert into public.website_installment_notification_outbox(plan_id,installment_number,kind,due_at) values(p_id,p_number,'completed',now()) on conflict do nothing;
 end if;
 perform private.website_installment_project(p_id);
 return 'paid';
end $$;
revoke execute on function public.website_installment_invoice_event(uuid,smallint,text,text,integer,timestamptz,text,text) from public,anon,authenticated;
grant execute on function public.website_installment_invoice_event(uuid,smallint,text,text,integer,timestamptz,text,text) to service_role;

alter table public.website_installment_plans add column if not exists consent_at timestamptz, add column if not exists consent_version text, add column if not exists quoted_grace_hours integer check(quoted_grace_hours=72);
create table if not exists public.website_installment_price_registry (
 package_key text primary key check(package_key in ('simulator','executive','ultra','ultimate','osce')),
 original_price_id text not null unique,
 stripe_product_id text not null unique,
 base_price_id text not null unique,
 final_price_id text not null,
 total_cents integer not null check(total_cents>2),
 access_calendar_months integer,
 access_weeks integer,
 livemode boolean not null,
 check((access_calendar_months=4 and access_weeks is null) or (access_calendar_months is null and access_weeks=16))
);
alter table public.website_installment_price_registry enable row level security;
revoke all on public.website_installment_price_registry from public,anon,authenticated;
grant select on public.website_installment_price_registry to service_role;
-- Authoritative dashboard state, callable only by service role after user authorization.
create or replace function public.website_installment_status_for_user(p_user_id uuid)
returns table(plan_id uuid,package_key text,total_cents integer,paid_cents bigint,
 outstanding_cents bigint,installments_paid bigint,next_due_at timestamptz,
 access_expires_at timestamptz,grace_hours integer,grace_deadline timestamptz,access_state text)
language sql stable security invoker set search_path='' as $$
 select p.id,p.package_key,p.total_cents,
 coalesce(a.paid_cents,0),p.total_cents-coalesce(a.paid_cents,0),
 a.paid_count,a.next_due,p.access_expires_at,s.grace_hours,
 case when a.first_paid and a.next_due<=now() then a.next_due+make_interval(hours=>s.grace_hours) end,
 public.website_installment_access_state(coalesce(a.first_paid,false),a.paid_count::integer,a.next_due,p.access_expires_at,p.risk_hold,s.grace_hours,now())
 from public.website_installment_plans p cross join public.website_installment_settings s
 cross join lateral(select count(*) filter(where i.paid_at is not null) as paid_count,
 sum(i.expected_cents) filter(where i.paid_at is not null) as paid_cents,
 bool_or(i.installment_number=1 and i.paid_at is not null) as first_paid,
 min(i.due_at) filter(where i.paid_at is null) as next_due
 from public.website_installment_invoices i where i.plan_id=p.id) a
 where p.user_id=p_user_id and s.singleton
 order by p.created_at desc
$$;
revoke execute on function public.website_installment_status_for_user(uuid) from public,anon,authenticated;
grant execute on function public.website_installment_status_for_user(uuid) to service_role;

CREATE OR REPLACE FUNCTION public.website_installment_risk_event(p_event text, p_intent text, p_customer text, p_reason text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare p public.website_installment_plans%rowtype;
begin
 if p_event is null or p_event !~ '^evt_[A-Za-z0-9]+$' or p_intent is null or p_intent !~ '^pi_[A-Za-z0-9]+$' or p_customer is null or p_customer !~ '^cus_[A-Za-z0-9]+$' or p_reason not in ('refund','dispute') then raise exception 'Invalid risk event';end if;
 select x.* into p from public.website_installment_plans x where x.stripe_customer_id=p_customer and (x.first_payment_intent_id=p_intent or exists(select 1 from public.website_installment_invoices i where i.plan_id=x.id and i.stripe_payment_intent_id=p_intent)) for update;
 if not found then return 'unrelated';end if;
 insert into public.website_installment_event_receipts(stripe_event_id) values(p_event) on conflict do nothing;
 if not found then return 'duplicate';end if;
 update public.website_installment_plans set risk_hold=true,plan_status='needs_review' where id=p.id;
 perform private.website_installment_project(p.id);
 return 'risk_hold';
end $function$
;
revoke execute on function public.website_installment_risk_event(text,text,text,text) from public,anon,authenticated;
grant execute on function public.website_installment_risk_event(text,text,text,text) to service_role;


create or replace function public.website_installment_risk_clear(p_event text,p_intent text,p_customer text)
returns text language plpgsql security definer set search_path='' as $$
declare p public.website_installment_plans%rowtype;
begin
 if p_event is null or p_event !~ '^evt_[A-Za-z0-9]+$' or p_intent is null or p_intent !~ '^pi_[A-Za-z0-9]+$' or p_customer is null or p_customer !~ '^cus_[A-Za-z0-9]+$' then raise exception 'Invalid risk event';end if;
 select x.* into p from public.website_installment_plans x where x.stripe_customer_id=p_customer and (x.first_payment_intent_id=p_intent or exists(select 1 from public.website_installment_invoices i where i.plan_id=x.id and i.stripe_payment_intent_id=p_intent)) for update;
 if not found then return 'unrelated';end if;
 insert into public.website_installment_event_receipts(stripe_event_id) values(p_event) on conflict do nothing;
 if not found then return 'duplicate';end if;
 update public.website_installment_plans set risk_hold=false,plan_status=case when exists(select 1 from public.website_installment_invoices i where i.plan_id=p.id and i.paid_at is null) then 'active' else 'closed' end where id=p.id;
 perform private.website_installment_project(p.id);
 return 'risk_cleared';
end $$;
revoke execute on function public.website_installment_risk_clear(text,text,text) from public,anon,authenticated;
grant execute on function public.website_installment_risk_clear(text,text,text) to service_role;
-- Admin unhold/release for needs_review plans (service role only).
create or replace function public.website_installment_admin_release(p_id uuid,p_close boolean)
returns text language plpgsql security definer set search_path='' as $$
declare p public.website_installment_plans%rowtype;
begin
 select * into strict p from public.website_installment_plans where id=p_id for update;
 if p_close then
   update public.website_installment_plans set risk_hold=false,plan_status='closed' where id=p_id;
 else
   update public.website_installment_plans set risk_hold=false,plan_status=case when p.enrollment_payment_id is null then 'pending' when exists(select 1 from public.website_installment_invoices i where i.plan_id=p.id and i.paid_at is null) then 'active' else 'closed' end where id=p_id;
 end if;
 if p.enrollment_payment_id is not null then perform private.website_installment_project(p_id);end if;
 return 'released';
end $$;
revoke execute on function public.website_installment_admin_release(uuid,boolean) from public,anon,authenticated;
grant execute on function public.website_installment_admin_release(uuid,boolean) to service_role;
-- Expire stale pending reservations so they cannot block checkout forever.
create or replace function public.website_installment_expire_stale_pending()
returns integer language plpgsql security definer set search_path='' as $$
declare n integer;
begin
 update public.website_installment_plans set plan_status='closed'
 where plan_status='pending' and enrollment_payment_id is null and created_at<now()-interval '48 hours';
 get diagnostics n=row_count; return n;
end $$;
revoke execute on function public.website_installment_expire_stale_pending() from public,anon,authenticated;
grant execute on function public.website_installment_expire_stale_pending() to service_role;

-- Service-only queue reconciler. Does not send live email or retry charges.
create or replace function public.website_installment_queue_due() returns integer
language plpgsql security definer set search_path='' as $$
declare inserted integer;
begin
 with due as (
 select p.id,i.installment_number,i.stripe_invoice_id,i.due_at,
 i.due_at+make_interval(hours=>s.grace_hours) as deadline
 from public.website_installment_plans p
 join public.website_installment_invoices i on i.plan_id=p.id
 cross join public.website_installment_settings s
 where p.plan_status='active' and not p.risk_hold and s.singleton
 and i.installment_number in (2,3) and i.paid_at is null and i.due_at<=now()
 and p.access_expires_at>now()
 ), jobs as (
 select id,installment_number,'failed'::text kind,due_at from due where now()<deadline
 union all select id,installment_number,'retry',due_at+interval '24 hours' from due
 where stripe_invoice_id is not null and now()>=due_at+interval '24 hours' and now()<deadline
 union all select id,installment_number,'warning',greatest(due_at,deadline-interval '24 hours') from due where now()>=greatest(due_at,deadline-interval '24 hours') and now()<deadline
 union all select id,installment_number,'suspended',deadline from due where now()>=deadline
 )
 insert into public.website_installment_notification_outbox(plan_id,installment_number,kind,due_at)
 select id,installment_number,kind,due_at from jobs on conflict do nothing;
 get diagnostics inserted=row_count;
 return inserted;
end $$;
revoke execute on function public.website_installment_queue_due() from public,anon,authenticated;
grant execute on function public.website_installment_queue_due() to service_role;
-- Consumers must re-check payment and current deadline immediately before sending or retrying.
create or replace function public.website_installment_actionable_outbox()
returns table(plan_id uuid,installment_number smallint,kind text,due_at timestamptz)
language sql stable security invoker set search_path='' as $$
 select n.plan_id,n.installment_number,n.kind,n.due_at
 from public.website_installment_notification_outbox n
 join public.website_installment_invoices i using(plan_id,installment_number)
 join public.website_installment_plans p on p.id=n.plan_id
 cross join public.website_installment_settings s
 where s.singleton and n.sent_at is null and n.due_at<=now() and not p.risk_hold
 and ((n.kind in ('failed','retry','warning','suspended') and p.plan_status='active'
 and p.access_expires_at>now() and i.paid_at is null
 and case n.kind when 'suspended' then now()>=i.due_at+make_interval(hours=>s.grace_hours)
 when 'warning' then now()>=i.due_at+make_interval(hours=>s.grace_hours)-interval '24 hours' and now()<i.due_at+make_interval(hours=>s.grace_hours)
 when 'retry' then i.stripe_invoice_id is not null and now()>=i.due_at+interval '24 hours' and now()<i.due_at+make_interval(hours=>s.grace_hours)
 else now()<i.due_at+make_interval(hours=>s.grace_hours) end)
 or (n.kind in ('recovered','completed') and i.paid_at is not null))
 order by n.due_at,n.plan_id,n.installment_number,n.kind;
$$;
revoke execute on function public.website_installment_actionable_outbox() from public,anon,authenticated;
grant execute on function public.website_installment_actionable_outbox() to service_role;

alter table public.website_installment_notification_outbox
 add column if not exists attempts integer not null default 0 check(attempts>=0),
 add column if not exists claimed_at timestamptz,
 add column if not exists provider_message_id text,
 add column if not exists last_error text;
create or replace function public.website_installment_claim_actions(p_limit int default 20)
returns table(plan_id uuid,installment_number smallint,kind text,attempts integer)
language sql security definer set search_path='' as $$
 with candidates as (
 select n.plan_id,n.installment_number,n.kind
 from public.website_installment_notification_outbox n
 join public.website_installment_actionable_outbox() a using(plan_id,installment_number,kind)
 where n.attempts<5 and (n.claimed_at is null or n.claimed_at<now()-interval '10 minutes')
 order by a.due_at,n.plan_id limit greatest(1,least(25,p_limit))
 for update of n skip locked
 ), claimed as (
 update public.website_installment_notification_outbox n set claimed_at=now(),attempts=n.attempts+1
 from candidates c where (n.plan_id,n.installment_number,n.kind)=(c.plan_id,c.installment_number,c.kind)
 returning n.plan_id,n.installment_number,n.kind,n.attempts
 ) select * from claimed
$$;
revoke execute on function public.website_installment_claim_actions(int) from public,anon,authenticated;
grant execute on function public.website_installment_claim_actions(int) to service_role;


create or replace function public.website_installment_set_grace(p_hours integer)
returns integer language plpgsql security definer set search_path='' as $$
declare p record;
begin
 if p_hours is distinct from 72 then raise exception 'Grace period is fixed at 72 hours';end if;
 update public.website_installment_settings set grace_hours=72 where singleton;
 for p in select id from public.website_installment_plans where enrollment_payment_id is not null and plan_status='active' loop
   perform private.website_installment_project(p.id);
 end loop;
 return 72;
end $$;
revoke execute on function public.website_installment_set_grace(integer) from public,anon,authenticated;
grant execute on function public.website_installment_set_grace(integer) to service_role;

-- Apply before the full-payment handler. Allow existing sessions to drain
-- for 24 hours before opening installments. The same lock is acquired in
-- website_installment_reserve. Keep separate MCQ and OSCE enrollment paths.
create table if not exists private.website_full_checkout_holds (
 user_id uuid references auth.users(id) on delete cascade,
 program text check (program in ('mcq','osce')),
 hold_until timestamptz not null,
 primary key(user_id,program)
);
alter table private.website_full_checkout_holds enable row level security;
revoke all on private.website_full_checkout_holds from public,anon,authenticated;
create or replace function public.website_guard_full_checkout(p_user uuid,p_program text,p_promotional boolean)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_program not in ('mcq','osce') or p_program is null or p_user is null or p_promotional is null then return false; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_user::text||':'||p_program,0));
 if exists(select 1 from public.website_installment_plans p where p.user_id=p_user
   and p.plan_status in ('pending','active','needs_review')
   and (case when p.package_key='osce' then 'osce' else 'mcq' end)=p_program)
 then return false; end if;
 -- Existing full checkouts can still be resumed or replaced. Never shorten
 -- an earlier hold. Allow five minutes for Stripe creation and delivery.
 insert into private.website_full_checkout_holds as h(user_id,program,hold_until)
 values(p_user,p_program,clock_timestamp()+case when p_promotional then interval '40 minutes' else interval '24 hours 5 minutes' end)
 on conflict(user_id,program) do update set hold_until=greatest(h.hold_until,excluded.hold_until);
 return true;
end $$;
revoke all on function public.website_guard_full_checkout(uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.website_guard_full_checkout(uuid,text,boolean) to service_role;
create or replace function private.website_check_full_checkout_hold()
returns trigger language plpgsql security definer set search_path='' as $$
declare k text:=case when new.package_key='osce' then 'osce' else 'mcq' end;
begin
 perform pg_advisory_xact_lock(hashtextextended(new.user_id::text||':'||k,0));
 if exists(select 1 from private.website_full_checkout_holds where user_id=new.user_id and program=k and hold_until>clock_timestamp())
 then raise exception 'Full checkout still open' using errcode='P0001'; end if;
 return new;
end $$;
revoke all on function private.website_check_full_checkout_hold() from public,anon,authenticated;
drop trigger if exists check_full_checkout_hold on public.website_installment_plans;
create trigger check_full_checkout_hold before insert on public.website_installment_plans
for each row when (new.plan_status='pending') execute function private.website_check_full_checkout_hold();
commit;
