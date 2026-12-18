begin;
alter table public.website_installment_plans
 add column enrollment_payment_id uuid unique references public.website_payments(id),
 add column stripe_customer_id text,
 add column first_payment_intent_id text unique,
 add column plan_status text not null default 'pending' check(plan_status in ('pending','active','closed','needs_review')),
 add column confirmed_at timestamptz;
alter table public.website_installment_invoices add column stripe_payment_intent_id text unique;
create unique index website_installment_one_open_program on public.website_installment_plans(user_id,(case when package_key='osce' then 'osce' else 'mcq' end)) where plan_status in ('pending','active','needs_review');
alter table public.program_entitlements add column website_installment_plan_id uuid references public.website_installment_plans(id);
-- Current plan deadline is stored with the existing educational projection. The original
-- paid term remains intact. All three payments clear the installment cap.
create function private.website_installment_cap(p_payment uuid) returns timestamptz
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
create function private.website_installment_project(p_id uuid) returns void language plpgsql set search_path='' as $$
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
create function public.website_installment_reserve(p_user uuid,p_package text) returns uuid language plpgsql security definer set search_path='' as $$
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
create function public.website_installment_activate(p_id uuid,p_session text,p_intent text,p_customer text,p_schedule text,p_actual_price text,p_amount integer,p_paid_at timestamptz,p_due2 timestamptz,p_due3 timestamptz)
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
 or p_session !~ '^cs_test_[A-Za-z0-9]+$' or p_intent !~ '^pi_[A-Za-z0-9]+$'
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
create function public.website_installment_invoice_event(p_id uuid,p_number smallint,p_event text,p_invoice text,p_amount integer,p_paid_at timestamptz,p_intent text,p_subscription text)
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
commit;
