update public.profiles
set platform = true
where shop_id = (select id from public.shops where slug = 'jaysolution-2');

select count(*)::int as platform_admins
from public.profiles
where platform;
