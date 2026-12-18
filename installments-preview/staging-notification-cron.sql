create extension if not exists pg_cron;
select vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'neo_installment_dispatch_test_v1') where not exists(select 1 from vault.secrets where name='neo_installment_dispatch_test_v1');
select cron.schedule('neo-installment-staging-dispatch-v1','* * * * *',$job$
select public.website_installment_queue_due();
select net.http_post(url:='https://aflbijopgdiewczhtvzf.supabase.co/functions/v1/website-installment-qa-scheduler',headers:=jsonb_build_object('Content-Type','application/json','x-test-token',decrypted_secret),body:='{}'::jsonb,timeout_milliseconds:=50000) from vault.decrypted_secrets where name='neo_installment_dispatch_test_v1' and exists(select 1 from public.website_installment_actionable_outbox());
$job$);