-- Staging only; additive changes to the isolated pilot order table.
begin;
alter table public.bookstore_sandbox_orders
  add column if not exists lulu_status text,
  add column if not exists lulu_tracking jsonb,
  add column if not exists lulu_checked_at timestamptz;
commit;
