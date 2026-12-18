begin;
alter table public.website_installment_notification_outbox
 add column attempts integer not null default 0 check(attempts>=0),
 add column claimed_at timestamptz,
 add column provider_message_id text,
 add column last_error text;
create function public.website_installment_claim_actions(p_limit int default 20)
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
commit;
