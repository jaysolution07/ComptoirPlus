-- ============================================================
-- Click & Collect — Migration 0004 : abonnement commerçant
-- La création de boutique est payante et autonome (Stripe).
-- ============================================================

alter table public.shops
  add column if not exists billing jsonb default '{}'::jsonb;

-- Le public ne lit JAMAIS les infos d'abonnement / Stripe
revoke all on public.shops from anon, authenticated;
grant select (
  id, slug, name, description, address, phone, email, logo_url,
  banner_url, background_color, accent_color, about,
  is_active, payment, pickup, created_at
) on public.shops to anon, authenticated;
