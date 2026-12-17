-- Apply to NeoClinIQ-Staging ONLY. No changes to existing checkout or entitlements.
begin;
create table if not exists public.bookstore_sandbox_orders (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  state text not null default 'quoted' check(state in ('quoted','checkout_created','paid','payment_failed','submitting','submitted','needs_review')),
  items jsonb not null,
  address jsonb not null,
  email text not null,
  shipping_level text not null,
  quote jsonb not null,
  total_cents integer not null check(total_cents > 0),
  stripe_session_id text unique,
  lulu_job_id text unique
);
alter table public.bookstore_sandbox_orders enable row level security;
revoke all on public.bookstore_sandbox_orders from public, anon, authenticated;
grant select,insert,update on public.bookstore_sandbox_orders to service_role;
insert into storage.buckets(id,name,public)
values ('bookstore-sandbox-private','bookstore-sandbox-private',false)
on conflict (id) do nothing;
-- Existing permissive storage policies must not grant access to this bucket.
drop policy if exists bookstore_sandbox_service_only on storage.objects;
create policy bookstore_sandbox_service_only on storage.objects
as restrictive for all to anon, authenticated
using (bucket_id <> 'bookstore-sandbox-private')
with check (bucket_id <> 'bookstore-sandbox-private');
commit;
