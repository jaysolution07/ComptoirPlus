-- Origine de la commande, consigne, et stock suivi par l'artisan.

alter table public.orders
  add column if not exists channel text not null default 'online';

alter table public.orders
  drop constraint if exists orders_channel_check;

alter table public.orders
  add constraint orders_channel_check check (channel in ('online', 'phone'));

alter table public.orders
  add column if not exists comment text not null default '';

alter table public.products
  add column if not exists stock_tracked boolean not null default false;

alter table public.products
  add column if not exists stock_qty numeric not null default 0;
