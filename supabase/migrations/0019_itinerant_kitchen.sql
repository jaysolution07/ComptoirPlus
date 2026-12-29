-- Artisan itinérant : site de présentation, préparation à la demande.
-- Pas de stock de produits finis. Le créneau dépend du temps de préparation
-- et du nombre de pièces possibles sur ce créneau.

alter table public.shops
  add column if not exists kind text not null default 'boutique';

alter table public.shops drop constraint if exists shops_kind_check;
alter table public.shops
  add constraint shops_kind_check check (kind in ('boutique', 'itinerant'));

grant select (kind) on public.shops to anon, authenticated;

alter table public.products
  add column if not exists prep_minutes integer not null default 10;

alter table public.products
  add column if not exists slot_capacity integer not null default 0;

grant select (prep_minutes, slot_capacity) on public.products to anon, authenticated;

create or replace function public.pickup_piece_occupancy(shop_slug text)
returns table (slot timestamptz, product_id text, taken integer)
language sql
stable
security definer
set search_path = public
as $$
  select
    o.pickup_datetime,
    item->>'productId',
    sum(
      case
        when coalesce(item->>'soldBy', 'piece') = 'weight' then 1
        else greatest(1, coalesce((item->>'quantity')::integer, 1))
      end
    )::integer
  from public.orders o
  join public.shops s on s.id = o.shop_id
  cross join lateral jsonb_array_elements(o.items) as item
  where s.slug = shop_slug
    and s.is_active
    and o.pickup_datetime >= now() - interval '1 day'
    and o.pickup_datetime < now() + interval '16 days'
    and o.status not in ('CANCELLED', 'FAILED')
    and coalesce(item->>'outOfStock', 'false') <> 'true'
    and coalesce(item->>'productId', '') <> ''
  group by o.pickup_datetime, item->>'productId'
$$;

revoke all on function public.pickup_piece_occupancy(text) from public;
grant execute on function public.pickup_piece_occupancy(text) to anon, authenticated;
