-- Compte Stripe Connect de l'artisan. L'identifiant n'est jamais lisible par le public :
-- seul le service role y accède, via les Edge Functions de paiement.

create table if not exists public.shop_payments (
  shop_id uuid primary key references public.shops(id) on delete cascade,
  stripe_account_id text not null default '',
  charges_enabled boolean not null default false,
  payouts_enabled boolean not null default false,
  details_submitted boolean not null default false,
  updated_at timestamptz default now()
);

alter table public.shop_payments enable row level security;
revoke all on public.shop_payments from anon, authenticated;
