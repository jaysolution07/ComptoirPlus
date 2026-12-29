-- Compte Brevo de l'artisan. La clé n'est jamais lisible par le public :
-- seul le service role y accède, via l'Edge Function admin-messages.

create table if not exists public.shop_messaging (
  shop_id uuid primary key references public.shops(id) on delete cascade,
  brevo_api_key text not null default '',
  brevo_account_email text not null default '',
  sender_name text not null default '',
  sender_email text not null default '',
  sms_sender text not null default '',
  updated_at timestamptz default now()
);

alter table public.shop_messaging enable row level security;
revoke all on public.shop_messaging from anon, authenticated;

alter table public.customers
  add column if not exists sms_opt_in boolean not null default false;
