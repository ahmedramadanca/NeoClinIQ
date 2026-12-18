CREATE OR REPLACE FUNCTION public.website_installment_status_for_user(p_user_id uuid)
 RETURNS TABLE(plan_id uuid, package_key text, total_cents integer, paid_cents bigint, outstanding_cents bigint, installments_paid bigint, next_due_at timestamp with time zone, access_expires_at timestamp with time zone, grace_hours integer, grace_deadline timestamp with time zone, access_state text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
select p.id,p.package_key,p.total_cents,
 coalesce(a.paid_cents,0),p.total_cents-coalesce(a.paid_cents,0),
 a.paid_count,a.next_due,p.access_expires_at,s.grace_hours,
 case when a.first_paid and a.next_due<=now() then a.next_due+make_interval(hours=>s.grace_hours) end,
 public.website_installment_access_state(coalesce(a.first_paid,false),a.paid_count::integer,a.next_due,p.access_expires_at,s.grace_hours,p.risk_hold,now())
from public.website_installment_plans p cross join public.website_installment_settings s
cross join lateral(select count(*) filter(where i.paid_at is not null) as paid_count,
 sum(i.expected_cents) filter(where i.paid_at is not null) as paid_cents,
 bool_or(i.installment_number=1 and i.paid_at is not null) as first_paid,
 min(i.due_at) filter(where i.paid_at is null) as next_due
 from public.website_installment_invoices i where i.plan_id=p.id) a
where p.user_id=p_user_id and s.singleton
and not (p.plan_status='closed' and p.stripe_checkout_session_id is null
 and p.confirmed_at is null and p.first_payment_intent_id is null and not p.risk_hold
 and not exists(select 1 from public.website_installment_invoices inv where inv.plan_id=p.id))
order by p.created_at desc
$function$
;