-- Fiche facultative : ingrédients, valeurs nutritionnelles, origine, conservation.
-- Un champ vide n’est pas affiché au client.

alter table public.products
  add column if not exists label jsonb not null default '{}'::jsonb;

grant select (label) on public.products to anon, authenticated;
