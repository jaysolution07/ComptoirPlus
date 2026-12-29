-- Nombre de commandes déjà prises sur chaque créneau, sans exposer les commandes.
-- Les annulations et les échecs libèrent la place.

create or replace function public.pickup_occupancy(shop_slug text)
returns table (slot timestamptz, taken integer)
language sql
stable
security definer
set search_path = public
as $$
  select o.pickup_datetime, count(*)::integer
  from public.orders o
  join public.shops s on s.id = o.shop_id
  where s.slug = shop_slug
    and s.is_active
    and o.pickup_datetime >= now() - interval '1 day'
    and o.pickup_datetime < now() + interval '16 days'
    and o.status not in ('CANCELLED', 'FAILED')
  group by o.pickup_datetime
$$;

revoke all on function public.pickup_occupancy(text) from public;
grant execute on function public.pickup_occupancy(text) to anon, authenticated;
