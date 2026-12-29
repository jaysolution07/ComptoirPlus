-- Réduction en pourcentage. Le prix catalogue reste dans price_cents.
-- shelf_category garde la catégorie d'origine pendant que l'article est en Promotion.

alter table public.products
  add column if not exists promo_percent integer not null default 0,
  add column if not exists shelf_category text not null default '';

grant select (promo_percent) on public.products to anon, authenticated;
