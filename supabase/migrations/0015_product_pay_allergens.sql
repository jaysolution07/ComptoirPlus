-- Paiement par article : carte possible, ou uniquement en boutique.
-- Les articles au kilo restent réglés en caisse quoi qu’il arrive.
-- allergens null = pas encore renseigné. ['aucun'] = aucun allergène.

alter table public.products
  add column if not exists pay_mode text not null default 'card';

alter table public.products
  drop constraint if exists products_pay_mode_check;

alter table public.products
  add constraint products_pay_mode_check check (pay_mode in ('card', 'pickup'));

alter table public.products
  add column if not exists allergens text[];

grant select (pay_mode, allergens) on public.products to anon, authenticated;
