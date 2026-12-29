# Comptoir+ — boutique click & collect pour les artisans de l’agroalimentaire

Une boutique en ligne **personnalisable** pour les artisans et producteurs :
boulangers, fromagers, maraîchers, traiteurs, épiciers. Le client commande et
vient retirer. Les commandes restent dans l’espace de l’artisan.

La page d'accueil est le **site vitrine** de la solution. La création d'un espace
commerçant est **payante et autonome** (abonnement Stripe, activation immédiate).

## Ce que fait l'application

### Portail client (site public)
- **Site vitrine** : explication de la solution, tarif, inscription commerçant
- Chaque professionnel dispose d'un lien public isolé vers sa boutique personnalisée
- Boutique personnalisée : **couleur de fond**, **couleur principale**, **photo de bannière**, section **« À propos »** (l'histoire)
- **Barre de recherche** + **filtres par catégorie** sur le catalogue de cette boutique
- Panier, choix du créneau de retrait, commande en ligne
- **Compte client optionnel et propre à la boutique** : accessible depuis le lien de la boutique, invité autorisé à commander
- Page « Mes commandes » affichant uniquement les commandes du client dans la boutique visitée
- Lien public copiable depuis l'admin pour la fiche Google Business

### Portail admin (espace commerçant pro, protégé par identifiant + mot de passe)
- **Création de boutique autonome et payante** (abonnement mensuel) puis **connexion**
- **Ma boutique** : nom, adresse, description, histoire/à propos, bannière, logo, ambiances, créneaux de retrait, boutique visible/masquée
- **Produits** : ajouter, modifier, supprimer, catégories, photos
- **Commandes** : liste des commandes de la boutique, avec statut et créneau de retrait

## Architecture

```
┌─ index.html (UN SEUL fichier : HTML + CSS + JS)
│  - portail client (accueil, boutique, panier, paiement, compte)
│  - portail admin (connexion, dashboard)
│  Clé anon publique (lecture seule via RLS)
┌─ Supabase (plan gratuit)
│  - Postgres : boutiques, produits, commandes, profils
│  - Auth : comptes commerçant et client (email + mot de passe)
│  - Edge Functions (clés secrètes côté serveur) :
│    create-admin, create-merchant, admin-shop, admin-products, admin-orders
│    create-order, confirm-order, get-order
│  Stripe (paiement des commandes et de l’abonnement)
```

**Pourquoi des Edge Functions ?** La clé Stripe et la clé service
role sont des secrets qui ne doivent jamais être dans le navigateur. Les Edge Functions
tournent côté Supabase et gardent ces secrets ; `index.html` ne contient que la clé
**anon** publique.

## Démarrage

Le projet est déjà configuré pour le projet Supabase `rkhlbnwuhapbtbgdiqcy`.
Il ne reste plus qu'à :

1. **Héberger `index.html` sur GitHub Pages**
   - Créer un repo GitHub, y pousser le dossier (`git init` → `git add .` → `git commit` → `git push`)
   - GitHub → repo → **Settings → Pages** → *Deploy from a branch* → branche `main`, dossier `/` → Save
   - Le site est en ligne sur `https://tonuser.github.io/<repo>/` (navigation par `#/...`)
2. **Paiement de l'abonnement commerçant (Stripe)**
   - Exécuter `supabase/migrations/0004_merchant_billing.sql` dans le SQL Editor
   - Déployer les Edge Functions (`node scripts/deploy-functions.mjs` avec `SUPABASE_ADMIN_TOKEN`)
   - Renseigner `STRIPE_SECRET_KEY` dans les secrets des Edge Functions
   - En développement, `SIMULATE_PAYMENT=true` permet de tester l'activation sans carte
   - Le tarif mensuel se règle via `MERCHANT_PRICE_CENTS` (2900 = 29,00 € TTC)
3. **La boutique**
   - Dans l’espace artisan, ajouter les produits, choisir une ambiance, puis partager le lien public

## Comptes

- **Espace commerçant** : aller sur `#/inscription` pour créer une boutique (paiement) ou `#/admin` pour se connecter
- **Compte client** : depuis une boutique, ouvrir `#/boutique/<slug>/compte` ou cliquer sur « Connexion / Inscription » dans le panier (facultatif pour commander)

## Flux d'une commande

1. Le client compose son panier et choisit un créneau de retrait.
2. L'Edge Function `create-order` valide le panier (prix depuis la base), crée la commande
   (statut `PENDING_PAYMENT`, rattachée au compte client s'il est connecté) et ouvre une
   session Stripe Checkout si le paiement en ligne est configuré.
3. Le client paie (ou simule le paiement en dev) → `confirm-order` vérifie et passe la commande `PAID`.
   Elle apparaît dans l’espace de l’artisan, prête à être préparée pour le retrait.

## Commandes manuelles (développement)

```bash
# Déployer les Edge Functions (après modification du code)
cd supabase
supabase link --project-ref rkhlbnwuhapbtbgdiqcy
supabase functions deploy --use-api

# Exécuter une migration SQL
cd ..
SUPABASE_ADMIN_TOKEN=sbp_... node scripts/run-sql.mjs supabase/migrations/0001_init.sql
```

## Structure

```
index.html                          l'application complète (HTML + CSS + JS en un seul fichier)
supabase/
  migrations/0001_init.sql          schéma Postgres + RLS (tables de base)
  migrations/0002_demo_data.sql   boutique + produits d'exemple
  migrations/0004_merchant_billing.sql  abonnement commerçant (colonne billing)
  functions/
    create-admin/                  (legacy) création compte — désormais payante
    create-merchant/               inscription commerçant payante (Stripe) + boutique
    admin-shop/                    config boutique (get/update)
    admin-products/                 CRUD produits
    admin-orders/                   liste des commandes
    create-order/                   création commande + Stripe Checkout
    confirm-order/                  confirmation du paiement
    get-order/                      statut public d'une commande
scripts/
  deploy-functions.mjs              déploie toutes les Edge Functions via Management API
  run-sql.mjs                       exécute un fichier SQL sur le projet
```