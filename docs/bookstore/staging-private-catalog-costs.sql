begin;
create table if not exists public.bookstore_sandbox_catalog_costs (
 sku text primary key check (sku ~ '^mcq-([1-9]|1[0-3])$'),
 volume smallint not null unique check (volume between 1 and 13),
 title text not null, lulu_project_id text not null unique, lulu_version int not null check(lulu_version>0),
 currency text not null default 'CAD' check(currency='CAD'),
 list_price_cents int not null check(list_price_cents>0),
 print_cost_cents int not null check(print_cost_cents>=0 and print_cost_cents<=list_price_cents),
 print_specification text not null, public_product_url text not null, verified_on date not null,
 source text not null default 'Lulu Projects Overview'
);
alter table public.bookstore_sandbox_catalog_costs enable row level security;
revoke all on public.bookstore_sandbox_catalog_costs from public, anon, authenticated;
grant select on public.bookstore_sandbox_catalog_costs to service_role;
commit;
-- Seed the actual print costs privately using the staging SQL editor; never commit them to GitHub.
