import { createClient } from 'jsr:@supabase/supabase-js@2';
import Stripe from 'npm:stripe@^16.12.0';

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
  Deno.env.get('SUPABASE_ANON_KEY')!,
);
const admin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

async function requirePlatform(req) {
  const authHeader = req.headers.get('Authorization') || '';
  const token = authHeader.replace(/^Bearer\s+/i, '');
  if (!token || token === Deno.env.get('SUPABASE_ANON_KEY')) return null;
  const { data, error } = await anonClient.auth.getUser(token);
  if (error || !data.user) return null;
  const { data: profile } = await admin
    .from('profiles')
    .select('id, role, platform')
    .eq('id', data.user.id)
    .maybeSingle();
  if (!profile?.platform || profile.role !== 'admin') return null;
  return data.user;
}

async function accountEmails() {
  const emails = new Map();
  let page = 1;
  for (;;) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(error.message);
    for (const user of data.users || []) emails.set(user.id, user.email || '');
    if (!data.users || data.users.length < 200) break;
    page += 1;
  }
  return emails;
}

function accountStatus(shop) {
  const billing = shop.billing && typeof shop.billing === 'object' ? shop.billing : {};
  if (billing.status === 'cancelled') return 'arrete';
  if (billing.status === 'active' && shop.is_active) return 'actif';
  if (billing.status === 'active') return 'masque';
  return 'sans-abonnement';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const user = await requirePlatform(req);
    if (!user) return json({ error: 'Accès réservé à Comptoir+' }, 403);

    const body = await req.json().catch(() => ({}));
    const action = body.action || 'overview';

    if (action === 'overview') {
      const { data: shops, error } = await admin
        .from('shops')
        .select('id, slug, name, kind, email, is_active, billing, created_at')
        .order('created_at', { ascending: false });
      if (error) return json({ error: error.message }, 500);

      const { data: profiles, error: profileErr } = await admin
        .from('profiles')
        .select('id, shop_id')
        .eq('role', 'admin');
      if (profileErr) return json({ error: profileErr.message }, 500);

      const emails = await accountEmails();
      const ownerByShop = new Map();
      for (const profile of profiles || []) {
        if (profile.shop_id) ownerByShop.set(profile.shop_id, profile.id);
      }

      const accounts = (shops || []).map((shop) => {
        const billing = shop.billing && typeof shop.billing === 'object' ? shop.billing : {};
        const ownerId = ownerByShop.get(shop.id) || '';
        return {
          shopId: shop.id,
          ownerId,
          self: ownerId === user.id,
          name: shop.name || '',
          slug: shop.slug || '',
          kind: shop.kind === 'itinerant' ? 'itinerant' : 'boutique',
          email: emails.get(ownerId) || shop.email || '',
          status: accountStatus(shop),
          provider: billing.provider || '',
          priceCents: Number(billing.priceCents) || 2900,
          createdAt: shop.created_at || '',
        };
      });

      const actifs = accounts.filter((account) => account.status === 'actif');
      const payants = actifs.filter((account) => account.provider === 'stripe');
      const tests = actifs.filter((account) => account.provider !== 'stripe');
      const arretes = accounts.filter((account) => account.status === 'arrete');
      const revenuMensuelCents = payants.reduce((sum, account) => sum + account.priceCents, 0);

      return json({
        ok: true,
        kpi: {
          artisans: accounts.length,
          actifs: actifs.length,
          payants: payants.length,
          tests: tests.length,
          arretes: arretes.length,
          revenuMensuelCents,
        },
        accounts,
      });
    }

    if (action === 'close' || action === 'reopen') {
      const shopId = String(body.shopId || '');
      if (!shopId) return json({ error: 'Boutique requise' }, 400);
      const { data: shop, error } = await admin
        .from('shops')
        .select('id, billing, is_active')
        .eq('id', shopId)
        .maybeSingle();
      if (error || !shop) return json({ error: 'Boutique introuvable' }, 404);
      const { data: owner } = await admin.from('profiles').select('id').eq('shop_id', shopId).eq('role', 'admin').maybeSingle();
      if (owner?.id === user.id) return json({ error: 'Le compte Comptoir+ ne se ferme pas depuis cette liste.' }, 403);
      const billing = shop.billing && typeof shop.billing === 'object' ? shop.billing : {};

      if (action === 'close') {
        const stripeKey = Deno.env.get('STRIPE_SECRET_KEY') || '';
        const subscriptionId = String(billing.stripeSubscriptionId || '');
        if (subscriptionId && stripeKey) {
          const stripe = new Stripe(stripeKey);
          await stripe.subscriptions.cancel(subscriptionId);
        }
        const { error: updateErr } = await admin.from('shops').update({
          is_active: false,
          billing: {
            ...billing,
            status: 'cancelled',
            cancelledAt: new Date().toISOString(),
          },
        }).eq('id', shop.id);
        if (updateErr) return json({ error: updateErr.message }, 500);
        return json({ ok: true });
      }

      if (billing.provider === 'stripe') {
        return json({ error: 'Un abonnement payé par carte se rouvre avec un nouveau paiement.' }, 409);
      }
      const { error: updateErr } = await admin.from('shops').update({
        is_active: true,
        billing: {
          ...billing,
          status: 'active',
          provider: billing.provider || 'simulated',
          priceCents: Number(billing.priceCents) || 2900,
          reopenedAt: new Date().toISOString(),
        },
      }).eq('id', shop.id);
      if (updateErr) return json({ error: updateErr.message }, 500);
      return json({ ok: true });
    }

    if (action === 'update') {
      const shopId = String(body.shopId || '');
      const name = String(body.name || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const slug = String(body.slug || '').trim().toLowerCase();
      const kind = body.kind === 'itinerant' ? 'itinerant' : 'boutique';
      if (!shopId || !name) return json({ error: 'Nom de boutique requis' }, 400);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'E-mail invalide' }, 400);
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return json({ error: 'Identifiant public invalide' }, 400);

      const { data: shop, error } = await admin.from('shops').select('id, slug').eq('id', shopId).maybeSingle();
      if (error || !shop) return json({ error: 'Boutique introuvable' }, 404);
      const { data: taken } = await admin.from('shops').select('id').eq('slug', slug).neq('id', shopId).maybeSingle();
      if (taken) return json({ error: 'Cet identifiant public est déjà utilisé' }, 409);

      const { data: owner } = await admin.from('profiles').select('id').eq('shop_id', shopId).eq('role', 'admin').maybeSingle();
      if (owner?.id) {
        const { error: emailErr } = await admin.auth.admin.updateUserById(owner.id, { email, email_confirm: true });
        if (emailErr) return json({ error: emailErr.message }, 400);
      }
      const { error: updateErr } = await admin.from('shops').update({ name, email, slug, kind }).eq('id', shopId);
      if (updateErr) return json({ error: updateErr.message }, 500);
      return json({ ok: true });
    }

    if (action === 'delete') {
      const shopId = String(body.shopId || '');
      if (!shopId) return json({ error: 'Boutique requise' }, 400);
      const { data: owner } = await admin.from('profiles').select('id, platform').eq('shop_id', shopId).eq('role', 'admin').maybeSingle();
      if (owner?.id === user.id || owner?.platform) {
        return json({ error: 'Ce compte Comptoir+ ne peut pas être supprimé ici.' }, 403);
      }
      const { data: shop } = await admin.from('shops').select('id, billing').eq('id', shopId).maybeSingle();
      if (!shop) return json({ error: 'Boutique introuvable' }, 404);
      const billing = shop.billing && typeof shop.billing === 'object' ? shop.billing : {};
      const stripeKey = Deno.env.get('STRIPE_SECRET_KEY') || '';
      const subscriptionId = String(billing.stripeSubscriptionId || '');
      if (subscriptionId && stripeKey) {
        const stripe = new Stripe(stripeKey);
        await stripe.subscriptions.cancel(subscriptionId);
      }
      const { error: orderErr } = await admin.from('orders').delete().eq('shop_id', shopId);
      if (orderErr) return json({ error: orderErr.message }, 500);
      const { error: shopErr } = await admin.from('shops').delete().eq('id', shopId);
      if (shopErr) return json({ error: shopErr.message }, 500);
      if (owner?.id) {
        const { error: userErr } = await admin.auth.admin.deleteUser(owner.id);
        if (userErr) return json({ error: userErr.message }, 500);
      }
      return json({ ok: true });
    }

    return json({ error: 'Action inconnue' }, 400);
  } catch (err) {
    console.error('platform-admin:', err);
    return json({ error: err.message || 'Erreur interne' }, 500);
  }
});
