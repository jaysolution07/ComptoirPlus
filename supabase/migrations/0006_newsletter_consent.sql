-- Accord newsletter, donné par le client lui-même.
-- Sans cet accord, la fiche existe mais aucun e-mail ne doit partir.

alter table public.customers
  add column if not exists newsletter_opt_in boolean not null default false,
  add column if not exists user_id uuid references auth.users(id) on delete set null;

create unique index if not exists customers_shop_user_idx
  on public.customers (shop_id, user_id)
  where user_id is not null;
