-- Le compte Comptoir+ se connecte avec l'adresse Gmail de l'éditeur.
update auth.users
set
  email = 'jaysolution07@gmail.com',
  email_confirmed_at = coalesce(email_confirmed_at, now()),
  updated_at = now()
where email = 'jaysss@hotmail.fr'
  and id in (select id from public.profiles where platform = true);

update auth.identities
set
  identity_data = jsonb_set(identity_data, '{email}', '"jaysolution07@gmail.com"', true),
  updated_at = now()
where user_id in (select id from public.profiles where platform = true)
  and provider = 'email';

update public.shops
set email = 'jaysolution07@gmail.com'
where slug = 'jaysolution-2'
  and email = 'jaysss@hotmail.fr';

select
  u.email,
  p.platform,
  s.slug,
  s.email as shop_email
from auth.users u
join public.profiles p on p.id = u.id
left join public.shops s on s.id = p.shop_id
where p.platform = true
   or lower(u.email) in ('jaysss@hotmail.fr', 'jaysolution07@gmail.com');
