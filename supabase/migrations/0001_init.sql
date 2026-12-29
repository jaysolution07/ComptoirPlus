-- ============================================================
-- Click & Collect — Schéma Supabase (Postgres)
-- Exécuter dans le SQL Editor du projet Supabase (ou supabase db push)
-- ============================================================

-- ---------- Boutiques ----------
create table if not exists public.shops (
  id          uuid primary key default gen_random_uuid(),
  slug        text unique not null,                -- ex. "ma-boutique" (URL publique)
  name        text not null,
  description text default '',
  address     text default '',
  phone       text default '',
  email       text default '',
  logo_url    text default '',
  is_active   boolean default true,

  -- Connexion à la caisse Toporder (JAMAIS exposée au public — réservée au service role)
  toporder    jsonb default '{"shopId":"","apiKey":"","baseUrl":"https://publicproxy.demo.toporder.fr","source":"ClickCollect"}'::jsonb,

  -- Paiement
  payment     jsonb default '{"online":true,"currency":"EUR"}'::jsonb,

  -- Retrait en boutique
  pickup      jsonb default '{"enabled":true,"slots":[],"leadTimeMinutes":30}'::jsonb,

  created_at  timestamptz default now()
);

-- ---------- Produits ----------
create table if not exists public.products (
  id                  uuid primary key default gen_random_uuid(),
  shop_id             uuid not null references public.shops(id) on delete cascade,
  name                text not null,
  description         text default '',
  price_cents         integer not null,            -- prix TTC en centimes (ex. 1860 = 18,60 €)
  vat_rate            numeric default 0.055,       -- taux de TVA, ex. 0.055 = 5,5 %
  image_url           text default '',
  category            text default '',
  available           boolean default true,
  -- Identifiant du produit dans le catalogue Toporder (pour la déduction de stock)
  toporder_product_id text default '',
  created_at          timestamptz default now()
);

-- ---------- Commandes ----------
create table if not exists public.orders (
  id              uuid primary key default gen_random_uuid(),
  shop_id         uuid not null references public.shops(id),
  order_number    text unique not null,            -- ex. CC-20260904-A1B2
  status          text default 'PENDING_PAYMENT',  -- PENDING_PAYMENT | PAID | PUSHED_TO_TOPORDER | FAILED | CANCELLED
  customer        jsonb not null,                  -- { lastname, email, phone }
  items           jsonb not null,                  -- [ { productId, toporderProductId, name, unitPriceCents, vatRate, quantity } ]
  totals          jsonb not null,                  -- { basketPrice, totalVAT } en euros
  payment         jsonb default '{}'::jsonb,       -- { provider, stripeSessionId, stripePaymentIntentId, amountCents, name, createDateTime }
  pickup_datetime timestamptz not null,
  toporder        jsonb default '{}'::jsonb,       -- { orderId, response, error, pushedAt }
  created_at      timestamptz default now(),
  updated_at      timestamptz default now()
);

create index if not exists products_shop_id_idx on public.products (shop_id);
create index if not exists orders_shop_id_idx on public.orders (shop_id);
create index if not exists orders_status_idx  on public.orders (status);

-- ============================================================
-- Sécurité (RLS)
--  - Le public (clé anon) ne lit QUE les boutiques actives et
--    les produits disponibles, sans jamais voir toporder.apiKey.
--  - Les écritures (commandes, paiement, push Toporder) passent
--    exclusivement par les Edge Functions (clé service role).
-- ============================================================

alter table public.shops   enable row level security;
alter table public.products enable row level security;
alter table public.orders  enable row level security;

-- Lecture publique : boutiques actives uniquement
create policy "public read active shops" on public.shops
  for select to anon, authenticated
  using (is_active = true);

-- Restriction de colonnes : la clé API Toporder n'est JAMAIS lisible par le public
revoke all on public.shops from anon, authenticated;
grant select (
  id, slug, name, description, address, phone, email, logo_url,
  is_active, payment, pickup, created_at
) on public.shops to anon, authenticated;

-- Lecture publique : produits disponibles uniquement
create policy "public read available products" on public.products
  for select to anon, authenticated
  using (available = true);

revoke all on public.products from anon, authenticated;
grant select (
  id, shop_id, name, description, price_cents, vat_rate,
  image_url, category, available, created_at
) on public.products to anon, authenticated;

-- Commandes : AUCUNE lecture/écriture publique (uniquement service role via Edge Functions)
revoke all on public.orders from anon, authenticated;

-- ============================================================
-- Boutique de démonstration (optionnel — commenter si inutile)
-- ============================================================
-- insert into public.shops (slug, name, description, address, pickup, toporder)
-- values (
--   'ma-boutique',
--   'Ma Boutique',
--   'Boulangerie artisanale au levain',
--   '12 rue du Commerce, 75000 Paris',
--   '{"enabled":true,"slots":["09:00","12:00","15:00","18:00"],"leadTimeMinutes":30}'::jsonb,
--   '{"shopId":"<shopId Toporder>","apiKey":"<clé API Toporder>","baseUrl":"https://publicproxy.demo.toporder.fr","source":"ClickCollect"}'::jsonb
-- );