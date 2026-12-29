-- Article vendu à la pièce ou au kilo. Le prix reste dans price_cents :
-- à la pièce, c’est le prix de l’unité ; au kilo, c’est le prix d’un kilogramme.

alter table public.products
  add column if not exists sold_by text not null default 'piece';

alter table public.products
  drop constraint if exists products_sold_by_check;

alter table public.products
  add constraint products_sold_by_check check (sold_by in ('piece', 'weight'));

grant select (sold_by) on public.products to anon, authenticated;
