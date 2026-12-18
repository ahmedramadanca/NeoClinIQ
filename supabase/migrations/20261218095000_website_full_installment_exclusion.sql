-- Apply before the full-payment handler. Allow existing sessions to drain
-- for 24 hours before opening installments. The same lock is acquired in
-- website_installment_reserve. Keep separate MCQ and OSCE enrollment paths.
create table private.website_full_checkout_holds (
 user_id uuid references auth.users(id) on delete cascade,
 program text check (program in ('mcq','osce')),
 hold_until timestamptz not null,
 primary key(user_id,program)
);
alter table private.website_full_checkout_holds enable row level security;
revoke all on private.website_full_checkout_holds from public,anon,authenticated;
create function public.website_guard_full_checkout(p_user uuid,p_program text,p_promotional boolean)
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
create function private.website_check_full_checkout_hold()
returns trigger language plpgsql security definer set search_path='' as $$
declare k text:=case when new.package_key='osce' then 'osce' else 'mcq' end;
begin
 perform pg_advisory_xact_lock(hashtextextended(new.user_id::text||':'||k,0));
 if exists(select 1 from private.website_full_checkout_holds where user_id=new.user_id and program=k and hold_until>clock_timestamp())
 then raise exception 'Full checkout still open' using errcode='P0001'; end if;
 return new;
end $$;
revoke all on function private.website_check_full_checkout_hold() from public,anon,authenticated;
create trigger check_full_checkout_hold before insert on public.website_installment_plans
for each row when (new.plan_status='pending') execute function private.website_check_full_checkout_hold();