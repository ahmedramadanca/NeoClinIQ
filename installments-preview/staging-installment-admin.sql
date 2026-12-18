begin;
create function public.website_installment_set_grace(p_hours integer)
returns integer language plpgsql security definer set search_path='' as $$
declare p record;
begin
 if p_hours is null or p_hours<24 or p_hours>336 then raise exception 'Invalid grace';end if;
 update public.website_installment_settings set grace_hours=p_hours where singleton;
 for p in select id from public.website_installment_plans where enrollment_payment_id is not null and plan_status='active' loop
   perform private.website_installment_project(p.id);
 end loop;
 return p_hours;
end $$;
revoke execute on function public.website_installment_set_grace(integer) from public,anon,authenticated;
grant execute on function public.website_installment_set_grace(integer) to service_role;
commit;
