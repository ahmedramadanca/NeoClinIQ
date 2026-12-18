-- Production scheduler: run once in Supabase SQL editor AFTER deploying
-- website-installment-dispatch with INSTALLMENT_DISPATCH_SECRET set to the
-- Vault secret value created below (copy it via dashboard, never commit it).
create extension if not exists pg_cron;
create extension if not exists pg_net;
select vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'neo_installment_dispatch_prod_v1')
 where not exists(select 1 from vault.secrets where name='neo_installment_dispatch_prod_v1');
select cron.schedule('neo-installment-prod-dispatch-v1','* * * * *',$job$
select public.website_installment_expire_stale_pending();
select public.website_installment_queue_due();
select net.http_post(
 url:='https://uxnqoglkqptnslsdowxn.supabase.co/functions/v1/website-installment-dispatch',
 headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||decrypted_secret),
 body:='{}'::jsonb, timeout_milliseconds:=50000)
 from vault.decrypted_secrets where name='neo_installment_dispatch_prod_v1'
 and exists(select 1 from public.website_installment_actionable_outbox());
$job$);
