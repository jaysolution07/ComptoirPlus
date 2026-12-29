#!/usr/bin/env bash
# ============================================================
# Configuration Supabase en une commande.
# Prérequis : supabase CLI installée + supabase login effectué.
#   npm install -g supabase   (ou voir https://supabase.com/docs/guides/cli)
#   supabase login
#
# Remplir d'abord supabase/.env (copie de .env.example).
# ============================================================
set -euo pipefail
cd "$(dirname "$0")/../supabase"

if [ ! -f .env ]; then
  echo "❌ Copie d'abord supabase/.env.example vers supabase/.env et remplis les valeurs."
  exit 1
fi

set -a
source .env
set +a

if [ -z "${SUPABASE_PROJECT_REF:-}" ]; then
  echo "❌ SUPABASE_PROJECT_REF vide dans supabase/.env"
  exit 1
fi

echo "→ Liaison au projet $SUPABASE_PROJECT_REF"
supabase link --project-ref "$SUPABASE_PROJECT_REF" --yes

echo "→ Création des tables (migrations SQL)"
supabase db push --project-ref "$SUPABASE_PROJECT_REF"

echo "→ Déploiement des Edge Functions"
supabase functions deploy create-order --project-ref "$SUPABASE_PROJECT_REF"
supabase functions deploy confirm-order --project-ref "$SUPABASE_PROJECT_REF"
supabase functions deploy get-order --project-ref "$SUPABASE_PROJECT_REF"

echo "→ Configuration des secrets"
supabase secrets set \
  SUPABASE_URL="$SUPABASE_URL" \
  SUPABASE_SERVICE_ROLE_KEY="$SUPABASE_SERVICE_ROLE_KEY" \
  FRONTEND_URL="$FRONTEND_URL" \
  STRIPE_SECRET_KEY="$STRIPE_SECRET_KEY" \
  SIMULATE_PAYMENT="$SIMULATE_PAYMENT" \
  --project-ref "$SUPABASE_PROJECT_REF"

echo ""
echo "✅ Terminé ! Renseigne maintenant dans index.html :"
echo "   SUPABASE_URL      = $SUPABASE_URL"
echo "   SUPABASE_ANON_KEY = (Settings -> API -> anon public — elle est PUBLIQUE, c'est normal)"
