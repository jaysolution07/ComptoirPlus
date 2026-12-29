-- Identité légale publique de la boutique (mentions, confidentialité, CGV).
-- Aucun secret : SIRET, forme, médiateur. La clé de caisse reste hors de cette colonne.

alter table public.shops
  add column if not exists legal jsonb not null default '{}'::jsonb;

grant select (legal) on public.shops to anon, authenticated;

-- Boutique de l'éditeur : identité déjà publiée sur jaysolution.fr.
update public.shops
set legal = jsonb_build_object(
  'companyName', 'JaySolution',
  'legalForm', 'Entrepreneur individuel',
  'siret', '93963162800012',
  'vatNumber', '',
  'capital', '',
  'director', 'Samuel Jay',
  'mediator', '',
  'address', '07400 Saint-Martin-sur-Lavezon'
)
where slug = 'jaysolution-2'
  and coalesce(legal, '{}'::jsonb) = '{}'::jsonb;

update public.shops
set legal = legal || jsonb_build_object('address', '07400 Saint-Martin-sur-Lavezon')
where slug = 'jaysolution-2'
  and coalesce(legal->>'address', '') = '';
