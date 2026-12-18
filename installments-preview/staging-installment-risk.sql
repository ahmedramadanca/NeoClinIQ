-- Recovered from staging; review before any production migration.
begin;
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
commit;
