begin;
-- Service-only queue reconciler. Does not send live email or retry charges.
create function public.website_installment_queue_due() returns integer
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
create function public.website_installment_actionable_outbox()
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
commit;
