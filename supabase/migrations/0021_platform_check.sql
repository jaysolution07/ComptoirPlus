select
  count(*) filter (where platform)::int as platform_admins,
  count(*) filter (where platform and role <> 'admin')::int as platform_without_shop_role
from public.profiles;
