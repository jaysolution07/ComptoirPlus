-- Espace Comptoir+ : un artisan peut aussi être administrateur de la plateforme.
alter table public.profiles
  add column if not exists platform boolean not null default false;

grant select (platform) on public.profiles to authenticated;
