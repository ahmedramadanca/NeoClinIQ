begin;
-- Staging price registry only. Production registry must be created from verified live price IDs.
create table public.website_installment_price_registry (
 package_key text primary key check(package_key in ('simulator','executive','ultra','ultimate','osce')),
 original_price_id text not null unique,
 stripe_product_id text not null unique,
 base_price_id text not null unique,
 final_price_id text not null,
 total_cents integer not null check(total_cents>2),
 access_calendar_months integer,
 access_weeks integer,
 livemode boolean not null default false check(livemode=false),
 check((access_calendar_months=4 and access_weeks is null) or (access_calendar_months is null and access_weeks=16))
);
insert into public.website_installment_price_registry values
 ('simulator','price_1UfnZ0JcwpCPYZ6lJVujlc8c','prod_VhBwYP7mF7qSWP','price_1Unu8VJcwpCPYZ6lJVWxMJP0','price_1Unu8cJcwpCPYZ6lA87hieOc',70000,4,null,false),
 ('executive','price_1Uj59LJcwpCPYZ6lzo55QH1E','prod_VkaJYN8LhIkGg5','price_1Unu8fJcwpCPYZ6lPR2DJ0D1','price_1Unu8mJcwpCPYZ6lIzGq5oyz',100000,4,null,false),
 ('ultra','price_1UfnZLJcwpCPYZ6ly8efmV1w','prod_VhBx8kPOjaG0vb','price_1Unu8pJcwpCPYZ6lh1WXtLi2','price_1Unu8rJcwpCPYZ6lwHVTq9tP',130000,4,null,false),
 ('ultimate','price_1UfnZlJcwpCPYZ6l7IB381aE','prod_VhBxg7PSwHzwyg','price_1Unu8uJcwpCPYZ6lLXHdPlV7','price_1Unu8uJcwpCPYZ6lLXHdPlV7',180000,4,null,false),
 ('osce','price_1UelkNJcwpCPYZ6l5nT2oOM3','prod_Vg80vW7O2yBd2K','price_1Unu8xJcwpCPYZ6lrw38eeBj','price_1Unu8xJcwpCPYZ6lrw38eeBj',180000,null,16,false);
alter table public.website_installment_price_registry enable row level security;
revoke all on public.website_installment_price_registry from public,anon,authenticated;
grant select on public.website_installment_price_registry to service_role;
-- Authoritative dashboard state, callable only by service role after user authorization.
create function public.website_installment_status_for_user(p_user_id uuid)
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
commit;
