-- ============================================================
-- Données de démonstration (exécuter APRÈS 0001_init.sql)
-- Remplace les <...> par les vraies valeurs avant d'aller en prod.
-- ============================================================

insert into public.shops (slug, name, description, address, pickup, toporder)
values (
  'ma-boutique',
  'Ma Boutique',
  'Boulangerie artisanale au levain — commandez, retirez en boutique',
  '12 rue du Commerce, 75000 Paris',
  '{"enabled":true,"slots":["09:00","12:00","15:00","18:00"],"leadTimeMinutes":30}'::jsonb,
  '{"shopId":"<shopId Toporder>","apiKey":"<clé API Toporder>","baseUrl":"https://publicproxy.demo.toporder.fr","source":"ClickCollect"}'::jsonb
)
on conflict (slug) do nothing;

insert into public.products (shop_id, name, description, price_cents, vat_rate, toporder_product_id)
select id, 'Pain au levain', '500 g, cuit le matin', 480, 0.055, '<id produit Toporder>'
from public.shops where slug = 'ma-boutique'
on conflict do nothing;

insert into public.products (shop_id, name, description, price_cents, vat_rate, toporder_product_id)
select id, 'Baguette tradition', '250 g, farine bio', 130, 0.055, '<id produit Toporder>'
from public.shops where slug = 'ma-boutique'
on conflict do nothing;

insert into public.products (shop_id, name, description, price_cents, vat_rate, toporder_product_id)
select id, 'Croissant au beurre', 'Pur beurre AOP', 150, 0.055, '<id produit Toporder>'
from public.shops where slug = 'ma-boutique'
on conflict do nothing;