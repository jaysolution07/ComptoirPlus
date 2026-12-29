import { createClient } from 'jsr:@supabase/supabase-js@2';
import Stripe from 'npm:stripe@^16.12.0';

// L'argent des commandes est encaissé sur le compte Stripe Connect de l'artisan
// (charge directe). Comptoir+ ne reçoit pas ces paiements et ne prend pas de commission.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

const anonClient = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_ANON_KEY')!
);
const admin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
);

function stripeClient() {
  const key = Deno.env.get('STRIPE_SECRET_KEY') || '';
  if (!key) return null;
  return new Stripe(key);
}

function stripeMessage(err) {
  return err?.raw?.message || err?.message || 'Stripe a refusé la demande';
}

function isMissingAccount(err) {
  return err?.code === 'resource_missing' || err?.raw?.code === 'resource_missing' || err?.statusCode === 404;
}

function pageRoot(body) {
  let origin = '';
  try {
    const url = new URL(String(body?.returnOrigin || ''));
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) origin = url.origin;
  } catch {
    origin = '';
  }
  if (!origin) return '';
  let path = String(body?.returnPath || '');
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || path.includes('?') || path.includes('#')) {
    path = '';
  }
  if (path.length > 180) path = '';
  return `${origin}${path || '/'}`;
}

function publicState(row) {
  const id = row?.stripe_account_id || '';
  return {
    connected: Boolean(id),
    chargesEnabled: Boolean(row?.charges_enabled),
    payoutsEnabled: Boolean(row?.payouts_enabled),
    detailsSubmitted: Boolean(row?.details_submitted),
    accountHint: id ? `···${id.slice(-4)}` : '',
  };
}

async function requireAdmin(req) {
  const authHeader = req.headers.get('Authorization') || '';
  if (!authHeader) return null;
  const { data, error } = await anonClient.auth.getUser(authHeader.replace('Bearer ', ''));
  if (error || !data.user) return null;

  const { data: profile } = await admin
    .from('profiles')
    .select('*')
    .eq('id', data.user.id)
    .single();
  if (!profile || profile.role !== 'admin' || !profile.shop_id) return null;

  const { data: shop } = await admin.from('shops').select('*').eq('id', profile.shop_id).single();
  if (!shop) return null;
  return { user: data.user, profile, shop };
}

async function loadRow(shopId) {
  const { data, error } = await admin
    .from('shop_payments')
    .select('shop_id, stripe_account_id, charges_enabled, payouts_enabled, details_submitted')
    .eq('shop_id', shopId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

async function setCardReady(shopId, ready) {
  const { data: shop, error } = await admin.from('shops').select('payment').eq('id', shopId).single();
  if (error) throw new Error(error.message);
  const payment = {
    ...(shop?.payment || {}),
    online: shop?.payment?.online !== false,
    currency: shop?.payment?.currency || 'EUR',
    cardReady: Boolean(ready),
  };
  const { error: updateErr } = await admin.from('shops').update({ payment }).eq('id', shopId);
  if (updateErr) throw new Error(updateErr.message);
}

async function saveRow(shopId, fields) {
  const { error } = await admin.from('shop_payments').upsert(
    { shop_id: shopId, ...fields, updated_at: new Date().toISOString() },
    { onConflict: 'shop_id' }
  );
  if (error) throw new Error(error.message);
}

async function syncAccount(stripe, shopId, accountId) {
  const account = await stripe.accounts.retrieve(accountId);
  const fields = {
    stripe_account_id: accountId,
    charges_enabled: Boolean(account.charges_enabled),
    payouts_enabled: Boolean(account.payouts_enabled),
    details_submitted: Boolean(account.details_submitted),
  };
  await saveRow(shopId, fields);
  await setCardReady(shopId, fields.charges_enabled);
  return publicState(fields);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const ctx = await requireAdmin(req);
    if (!ctx) return json({ error: 'Connexion commerçant requise' }, 401);
    if (ctx.shop?.billing?.status === 'cancelled') return json({ error: 'Abonnement arrêté. La boutique est fermée.' }, 403);

    const body = await req.json().catch(() => ({}));
    const action = body.action || 'status';
    const stripe = stripeClient();
    const empty = publicState(null);

    if (action === 'status' || action === 'refresh') {
      if (!stripe) return json({ ok: true, platformReady: false, ...empty });
      const row = await loadRow(ctx.shop.id);
      if (!row?.stripe_account_id) return json({ ok: true, platformReady: true, ...empty });
      try {
        const state = await syncAccount(stripe, ctx.shop.id, row.stripe_account_id);
        return json({ ok: true, platformReady: true, ...state });
      } catch (err) {
        if (!isMissingAccount(err)) throw err;
        await saveRow(ctx.shop.id, {
          stripe_account_id: '',
          charges_enabled: false,
          payouts_enabled: false,
          details_submitted: false,
        });
        await setCardReady(ctx.shop.id, false);
        return json({ ok: true, platformReady: true, ...empty });
      }
    }

    if (action === 'connect') {
      if (!stripe) {
        return json({
          error: 'Le paiement par carte n’est pas encore activé sur Comptoir+. Il le sera dès que la clé Stripe de la plateforme sera en place.',
        }, 503);
      }
      const root = pageRoot(body);
      if (!root) {
        return json({
          error: 'Ouvrez l’espace artisan depuis une adresse web (http ou https) pour connecter Stripe.',
        }, 400);
      }

      let accountId = (await loadRow(ctx.shop.id))?.stripe_account_id || '';
      if (accountId) {
        try {
          await stripe.accounts.retrieve(accountId);
        } catch (err) {
          if (!isMissingAccount(err)) throw err;
          accountId = '';
        }
      }
      if (!accountId) {
        const account = await stripe.accounts.create({
          type: 'express',
          country: 'FR',
          email: ctx.shop.email || ctx.user.email || undefined,
          capabilities: {
            card_payments: { requested: true },
            transfers: { requested: true },
          },
          business_profile: ctx.shop.name ? { name: ctx.shop.name } : undefined,
          metadata: { shopId: ctx.shop.id },
        });
        accountId = account.id;
        await saveRow(ctx.shop.id, {
          stripe_account_id: accountId,
          charges_enabled: false,
          payouts_enabled: false,
          details_submitted: false,
        });
      }

      const link = await stripe.accountLinks.create({
        account: accountId,
        type: 'account_onboarding',
        refresh_url: `${root}?stripe=refresh`,
        return_url: `${root}?stripe=retour`,
      });
      return json({ ok: true, url: link.url });
    }

    if (action === 'dashboard') {
      if (!stripe) {
        return json({
          error: 'Le paiement par carte n’est pas encore activé sur Comptoir+.',
        }, 503);
      }
      const row = await loadRow(ctx.shop.id);
      if (!row?.stripe_account_id || !row.details_submitted) {
        return json({ error: 'Terminez d’abord l’inscription Stripe.' }, 400);
      }
      const link = await stripe.accounts.createLoginLink(row.stripe_account_id);
      return json({ ok: true, url: link.url });
    }

    return json({ error: 'Action inconnue' }, 400);
  } catch (err) {
    console.error('admin-payments:', err);
    return json({ error: stripeMessage(err) }, 500);
  }
});
