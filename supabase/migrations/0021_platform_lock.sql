-- Un artisan ne peut ni lire le drapeau d'un autre compte, ni se donner l'accès Comptoir+.
revoke insert, update, delete on public.profiles from anon, authenticated;
revoke update (platform) on public.profiles from anon, authenticated;
