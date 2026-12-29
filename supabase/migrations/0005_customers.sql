-- Carnet clients de l'artisan. Pas de lecture publique :
-- l'accès passe par l'Edge Function admin-customers (service role).

create table if not exists public.customers (
  id          uuid primary key default gen_random_uuid(),
  shop_id     uuid not null references public.shops(id) on delete cascade,
  first_name  text default '',
  last_name   text default '',
  email       text default '',
  phone       text default '',
  created_at  timestamptz default now()
);

create index if not exists customers_shop_id_idx on public.customers (shop_id);

create unique index if not exists customers_shop_email_idx
  on public.customers (shop_id, email)
  where email <> '';

create unique index if not exists customers_shop_phone_idx
  on public.customers (shop_id, phone)
  where phone <> '';

alter table public.customers enable row level security;
revoke all on public.customers from anon, authenticated;
