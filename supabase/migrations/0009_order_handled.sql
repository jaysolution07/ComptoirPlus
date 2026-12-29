-- Case « traitée » sur la commande préparée par l'artisan.

alter table public.orders
  add column if not exists handled boolean not null default false;
