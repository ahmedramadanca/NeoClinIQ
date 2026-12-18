begin;
update public.website_installment_settings set checkout_enabled=true where singleton;
do $qa$
declare r public.website_installment_price_registry%rowtype; u uuid; pid uuid; pay uuid; tag text; first_amount integer; expiry timestamptz; capability text; program_key text; other_program text; st text; n integer:=0;
begin
 for r in select * from public.website_installment_price_registry order by package_key loop
  n:=n+1;u:=gen_random_uuid();tag:=replace(u::text,'-','');first_amount:=r.total_cents/3;program_key:=case when r.package_key='osce' then 'osce' else 'mcq' end;other_program:=case when program_key='osce' then 'mcq' else 'osce' end;
  insert into auth.users(id,aud,role,email,created_at,updated_at) values(u,'authenticated','authenticated','installment-qa-'||tag||'@example.invalid',now(),now());
  insert into public.program_entitlements(user_id,program,active,expires_at,source) values(u,other_program,true,now()+interval '1 year','manual');
  pid:=public.website_installment_reserve(u,r.package_key);
  begin perform public.website_installment_reserve(u,r.package_key);raise exception 'duplicate reservation permitted';exception when others then if sqlerrm='duplicate reservation permitted' then raise;end if;end;
  update public.website_installment_plans set stripe_checkout_session_id='cs_test_'||tag where id=pid;
  pay:=public.website_installment_activate(pid,'cs_test_'||tag,'pi_'||tag,'cus_'||tag,'sub_sched_'||tag,'price_'||tag,first_amount,now(),now()+interval '1 month',now()+interval '2 months');
  if public.website_installment_activate(pid,'cs_test_'||tag,'pi_'||tag,'cus_'||tag,'sub_sched_'||tag,'price_'||tag,first_amount,now(),now()+interval '1 month',now()+interval '2 months')<>pay then raise exception 'initial idempotency failure';end if;
  select access_expires_at into expiry from public.website_installment_plans where id=pid;
  if expiry<>(now()+(case when program_key='osce' then interval '16 weeks' else interval '4 months' end)) then raise exception 'expiry changed';end if;
  if (select amount_cents from public.website_payments where id=pay)<>first_amount then raise exception 'ledger inflated';end if;
  if (select sum(expected_cents) from public.website_installment_invoices where plan_id=pid)<>r.total_cents then raise exception 'amount mismatch';end if;
  capability:=case r.package_key when 'simulator' then 'question_bank' when 'executive' then 'executive_library' when 'ultra' then 'library' when 'ultimate' then 'question_bank' else null end;
  if program_key='mcq' then
   if not public.website_mcq_has_capability(u,capability) then raise exception 'first access failed %',r.package_key;end if;
   if public.website_mcq_tier_extension_cycle(u,r.package_key) is not null then raise exception 'unpaid extension allowed';end if;
  elsif not exists(select 1 from public.program_entitlements where user_id=u and program='osce' and active and expires_at>now()) then raise exception 'OSCE first access failed';
  end if;
  -- Notification ordering on the default 72h configuration.
  update public.website_installment_invoices set due_at=now() where plan_id=pid and installment_number=2;
  st:=public.website_installment_invoice_event(pid,2::smallint,'evt_'||tag||'earlyfail','in_'||tag||'two',first_amount,null,null,'sub_'||tag);
  perform public.website_installment_queue_due();
  if not exists(select 1 from public.website_installment_actionable_outbox() a where a.plan_id=pid and a.kind='failed') then raise exception 'missing immediate notification';end if;
  if exists(select 1 from public.website_installment_actionable_outbox() a where a.plan_id=pid and a.kind in ('retry','warning','suspended')) then raise exception 'premature notifications';end if;
  update public.website_installment_invoices set due_at=now()-interval '24 hours' where plan_id=pid and installment_number=2;
  perform public.website_installment_queue_due();
  if not exists(select 1 from public.website_installment_actionable_outbox() a where a.plan_id=pid and a.kind='retry') then raise exception 'missing day-one retry';end if;
  if exists(select 1 from public.website_installment_actionable_outbox() a where a.plan_id=pid and a.kind in ('warning','suspended')) then raise exception 'premature warning';end if;
  update public.website_installment_invoices set due_at=now()-interval '48 hours' where plan_id=pid and installment_number=2;
  perform public.website_installment_queue_due();
  if not exists(select 1 from public.website_installment_actionable_outbox() a where a.plan_id=pid and a.kind='warning') then raise exception 'missing day-two warning';end if;
  -- Advance logical time by moving the synthetic due date to the exact 72h boundary.
  update public.website_installment_invoices set due_at=now()-interval '72 hours' where plan_id=pid and installment_number=2;
  st:=public.website_installment_invoice_event(pid,2::smallint,'evt_'||tag||'fail','in_'||tag||'two',first_amount,null,null,'sub_'||tag);
  perform private.website_installment_project(pid);
  perform public.website_installment_queue_due();
  if not exists(select 1 from public.website_installment_actionable_outbox() a where a.plan_id=pid and a.kind='suspended') then raise exception 'missing suspended notification';end if;
  if exists(select 1 from public.website_installment_actionable_outbox() a where a.plan_id=pid and a.kind in ('failed','retry','warning')) then raise exception 'stale notification';end if;
  if (select access_state from public.website_installment_status_for_user(u) where plan_id=pid)<>'suspended' then raise exception 'grace failure %',r.package_key;end if;
  if program_key='mcq' and public.website_mcq_has_capability(u,capability) then raise exception 'MCQ access not suspended';end if;
  if program_key='osce' and exists(select 1 from public.program_entitlements where user_id=u and program='osce' and active and expires_at>now()) then raise exception 'OSCE access not suspended';end if;
  st:=public.website_installment_invoice_event(pid,2::smallint,'evt_'||tag||'paid','in_'||tag||'two',first_amount,now(),'pi_'||tag||'two','sub_'||tag);
  if st<>'paid' then raise exception 'recovery failed';end if;
  if not exists(select 1 from public.website_installment_actionable_outbox() a where a.plan_id=pid and a.kind='recovered') then raise exception 'missing recovery notification';end if;
  if exists(select 1 from public.website_installment_actionable_outbox() a where a.plan_id=pid and a.kind in ('failed','retry','warning','suspended')) then raise exception 'stale notification after recovery';end if;
  if public.website_installment_invoice_event(pid,2::smallint,'evt_'||tag||'paid','in_'||tag||'two',first_amount,now(),'pi_'||tag||'two','sub_'||tag)<>'duplicate' then raise exception 'duplicate delivery not rejected';end if;
  if public.website_installment_invoice_event(pid,2::smallint,'evt_'||tag||'latefailure','in_'||tag||'two',first_amount,null,null,'sub_'||tag)<>'already_paid' then raise exception 'late failure not ignored';end if;
  if (select access_state from public.website_installment_status_for_user(u) where plan_id=pid)<>'active' then raise exception 'recovery status failure';end if;
  if program_key='mcq' and not public.website_mcq_has_capability(u,capability) then raise exception 'MCQ recovery failed';end if;
  if program_key='osce' and not exists(select 1 from public.program_entitlements where user_id=u and program='osce' and active and expires_at>now()) then raise exception 'OSCE recovery failed';end if;
  update public.website_installment_invoices set due_at=now()-interval '1 minute' where plan_id=pid and installment_number=3;
  st:=public.website_installment_invoice_event(pid,3::smallint,'evt_'||tag||'last','in_'||tag||'three',r.total_cents-2*first_amount,now(),'pi_'||tag||'three','sub_'||tag);
  if st<>'paid' or (select access_state from public.website_installment_status_for_user(u) where plan_id=pid)<>'fully_paid' then raise exception 'completion failure';end if;
  if (select access_expires_at from public.website_installment_plans where id=pid)<>expiry then raise exception 'expiry extended';end if;
  if not exists(select 1 from public.program_entitlements where user_id=u and program=other_program and active and expires_at=now()+interval '1 year' and source='manual') then raise exception 'unrelated grant modified';end if;
  if program_key='mcq' and public.website_mcq_tier_extension_cycle(u,r.package_key)<>pay then raise exception 'extension not restored on payoff';end if;
 end loop;
 if n<>5 then raise exception 'not all packages tested';end if;
end $qa$;
rollback;
