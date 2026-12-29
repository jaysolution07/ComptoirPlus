-- Mise en page, typographie et phrase de bannière choisies par l'artisan.
-- La couleur reste dans accent_color : le reste de la palette est calculé.

alter table public.shops
  add column if not exists appearance jsonb not null default '{}'::jsonb;

grant select (appearance) on public.shops to anon, authenticated;
