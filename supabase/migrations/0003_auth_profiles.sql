-- ============================================================
-- Click & Collect — Migration 0003 : comptes + personnalisation
-- Ajoute les profils (admin/client), la personnalisation de
-- boutique (couleur, bannière, à propos) et le lien client.
-- ============================================================

-- ---------- Personnalisation boutique ----------
alter table public.shops
  add column if not exists banner_url text default '',
  add column if not exists background_color text default '#f6f5f2',
  add column if not exists accent_color text default '#0f766e',
  add column if not exists about text default '';

-- ---------- Lien client sur les commandes (optionnel : invité autorisé) ----------
alter table public.orders
  add column if not exists customer_id uuid references auth.users(id) on delete set null;

create index if not exists orders_customer_id_idx on public.orders (customer_id);

-- ---------- Profils (admin = commerçant pro, client = acheteur) ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'client')),
  shop_id uuid references public.shops(id) on delete set null, -- réservé aux admins
  created_at timestamptz default now()
);

alter table public.profiles enable row level security;

-- Un utilisateur peut lire SON profil uniquement
create policy "read own profile" on public.profiles
  for select to authenticated
  using (id = auth.uid());

-- Les écritures (création de profil au moment de l'inscription) passent
-- par les Edge Functions (service role). Voir functions/create-admin.

-- ---------- Le client connecté lit SES commandes ----------
grant select on public.orders to authenticated;
create policy "read own orders" on public.orders
  for select to authenticated
  using (customer_id = auth.uid());

-- ---------- Le public lit les nouvelles colonnes de personnalisation ----------
grant select (banner_url, background_color, accent_color, about)
  on public.shops to anon, authenticated;

revoke all on public.profiles from anon;