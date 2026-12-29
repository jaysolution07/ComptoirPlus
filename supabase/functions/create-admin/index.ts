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

function slugify(s) {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function merchantPriceCents() {
  const n = Number(Deno.env.get('MERCHANT_PRICE_CENTS') || '2900');
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 2900;
}

function merchantPlan() {
  return {
    name: 'Comptoir+ — boutique en ligne',
    priceCents: merchantPriceCents(),
    interval: 'month',
    currency: 'EUR',
  };
}

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
);
const anonClient = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_ANON_KEY')!
);

const PUBLIC_COLUMNS = {
  name: '',
  description: '',
  address: '',
  phone: '',
  email: '',
  logo_url: '',
  banner_url: '',
  background_color: '#F6F1EA',
  accent_color: '#C45C38',
  about: '',
  is_active: true,
  payment: { online: true, currency: 'EUR' },
  pickup: { enabled: true, slots: ['09:00', '12:00', '18:00'], leadTimeMinutes: 30 },
  toporder: {
    shopId: '',
    apiKey: '',
    baseUrl: 'https://publicproxy.demo.toporder.fr',
    source: 'ComptoirPlus',
  },
};

async function getUserFromRequest(req) {
  const authHeader = req.headers.get('Authorization') || '';
  const token = authHeader.replace(/^Bearer\s+/i, '');
  if (!token || token === Deno.env.get('SUPABASE_ANON_KEY')) return null;
  const { data, error } = await anonClient.auth.getUser(token);
  if (error || !data.user) return null;
  return data.user;
}

async function findAdminProfile(userId) {
  const { data } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle();
  return data;
}

async function createShopForUser({ user, shopName, address, billing }) {
  const existing = await findAdminProfile(user.id);
  if (existing?.role === 'admin' && existing.shop_id) {
    const { data: shop } = await supabase.from('shops').select('*').eq('id', existing.shop_id).maybeSingle();
    return { shop, already: true };
  }

  const baseSlug = slugify(shopName) || 'boutique';
  let shopSlug = baseSlug;
  let shop = null;
  let lastError = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = {
      ...PUBLIC_COLUMNS,
      slug: shopSlug,
      name: shopName,
      address: address || '',
      email: user.email || '',
    };
    if (billing) row.billing = billing;
    let { data, error } = await supabase.from('shops').insert(row).select().single();
    if (error && billing && /billing/i.test(String(error.message || ''))) {
      delete row.billing;
      ({ data, error } = await supabase.from('shops').insert(row).select().single());
    }
    if (!error) {
      shop = data;
      break;
    }
    lastError = error;
    if (!String(error.message || '').includes('duplicate')) break;
    shopSlug = `${baseSlug}-${Math.random().toString(36).slice(2, 6)}`;
  }
  if (!shop) {
    throw new Error(lastError?.message || 'Impossible de créer la boutique (slug en conflit)');
  }

  const { error: profileErr } = await supabase.from('profiles').upsert({
    id: user.id,
    role: 'admin',
    shop_id: shop.id,
  });
  if (profileErr) throw new Error(profileErr.message);

  await supabase.auth.admin.updateUserById(user.id, {
    user_metadata: {
      ...(user.user_metadata || {}),
      pending_shop_name: null,
      pending_shop_address: null,
      pending_signup: false,
    },
  });

  return { shop, already: false };
}

function frontendBase(body) {
  const raw = String(body?.returnUrl || Deno.env.get('FRONTEND_URL') || 'http://localhost:5500');
  return raw.replace(/\/$/, '');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({}));
    const action = body.action || 'checkout';

    if (action === 'pricing') {
      return json({ ok: true, plan: merchantPlan() });
    }

    if (action === 'checkout') {
      const shopName = String(body.shopName || '').trim();
      const address = String(body.address || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!shopName) return json({ error: 'Nom de boutique requis' }, 400);

      let user = await getUserFromRequest(req);
      if (!user) {
        if (!email || !password) return json({ error: 'Email et mot de passe requis' }, 400);
        if (password.length < 6) return json({ error: 'Mot de passe trop court (6 caractères minimum)' }, 400);

        const { data: created, error: authErr } = await supabase.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          user_metadata: {
            pending_shop_name: shopName,
            pending_shop_address: address,
            pending_signup: true,
          },
        });
        if (authErr) {
          if (String(authErr.message || '').toLowerCase().includes('already')) {
            const { data: signed, error: signErr } = await anonClient.auth.signInWithPassword({ email, password });
            if (signErr || !signed.user) {
              return json({ error: 'Cet email est déjà utilisé. Connectez-vous pour finaliser votre boutique.' }, 409);
            }
            user = signed.user;
          } else {
            return json({ error: authErr.message }, 400);
          }
        } else {
          user = created.user;
        }
      }

      const profile = await findAdminProfile(user.id);
      if (profile?.role === 'client') {
        return json({ error: 'Cet email est déjà utilisé par un compte client. Choisissez une autre adresse pour l’espace commerçant.' }, 409);
      }
      if (profile?.role === 'admin' && profile.shop_id) {
        return json({ error: 'Ce compte a déjà une boutique. Connectez-vous à l’espace commerçant.' }, 409);
      }

      await supabase.auth.admin.updateUserById(user.id, {
        user_metadata: {
          ...(user.user_metadata || {}),
          pending_shop_name: shopName,
          pending_shop_address: address,
          pending_signup: true,
        },
      });

      const plan = merchantPlan();
      const stripeKey = Deno.env.get('STRIPE_SECRET_KEY');
      const canSimulate = Deno.env.get('SIMULATE_PAYMENT') === 'true';

      if (stripeKey) {
        const stripe = new Stripe(stripeKey);
        const origin = frontendBase(body);
        const session = await stripe.checkout.sessions.create({
          mode: 'subscription',
          customer_email: user.email || email || undefined,
          line_items: [
            {
              price_data: {
                currency: 'eur',
                product_data: {
                  name: plan.name,
                  description: 'Boutique en ligne click & collect, commandes et liaison caisse Toporder',
                },
                unit_amount: plan.priceCents,
                recurring: { interval: 'month' },
              },
              quantity: 1,
            },
          ],
          metadata: {
            userId: user.id,
            shopName,
            address,
            type: 'merchant_subscription',
          },
          success_url: `${origin}/?session_id={CHECKOUT_SESSION_ID}#/inscription/confirmation`,
          cancel_url: `${origin}/#/inscription`,
        });
        return json({
          ok: true,
          checkoutUrl: session.url,
          userId: user.id,
          email: user.email,
          plan,
        });
      }

      if (canSimulate) {
        return json({
          ok: true,
          simulate: true,
          checkoutUrl: null,
          userId: user.id,
          email: user.email,
          plan,
        });
      }

      return json({ error: 'Paiement non configuré. Ajoutez STRIPE_SECRET_KEY pour activer l’inscription.' }, 503);
    }

    if (action === 'confirm') {
      const plan = merchantPlan();
      let userId = '';
      let shopName = '';
      let address = '';
      let billing = {
        status: 'active',
        plan: 'monthly',
        priceCents: plan.priceCents,
        paidAt: new Date().toISOString(),
        provider: '',
      };

      if (body.simulate) {
        if (Deno.env.get('SIMULATE_PAYMENT') !== 'true') {
          return json({ error: 'La simulation de paiement n’est pas autorisée' }, 403);
        }
        const user = await getUserFromRequest(req);
        if (!user) return json({ error: 'Connectez-vous pour activer votre boutique' }, 401);
        userId = user.id;
        shopName = String(body.shopName || user.user_metadata?.pending_shop_name || '').trim();
        address = String(body.address || user.user_metadata?.pending_shop_address || '').trim();
        billing.provider = 'simulated';
      } else if (body.stripeSessionId && Deno.env.get('STRIPE_SECRET_KEY')) {
        const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!);
        const session = await stripe.checkout.sessions.retrieve(String(body.stripeSessionId));
        if (session.payment_status !== 'paid' && session.status !== 'complete') {
          return json({ error: 'Paiement non confirmé' }, 402);
        }
        if (session.metadata?.type && session.metadata.type !== 'merchant_subscription') {
          return json({ error: 'Session Stripe invalide' }, 400);
        }
        userId = session.metadata?.userId || '';
        shopName = session.metadata?.shopName || '';
        address = session.metadata?.address || '';
        billing.provider = 'stripe';
        billing.stripeSessionId = session.id;
        billing.stripeCustomerId = session.customer || '';
        billing.stripeSubscriptionId = session.subscription || '';
      } else {
        return json({ error: 'Paiement non confirmé' }, 402);
      }

      if (!userId || !shopName) return json({ error: 'Informations d’inscription incomplètes' }, 400);

      const { data: authUser, error: userErr } = await supabase.auth.admin.getUserById(userId);
      if (userErr || !authUser?.user) return json({ error: 'Compte introuvable' }, 404);

      const { shop, already } = await createShopForUser({
        user: authUser.user,
        shopName,
        address,
        billing,
      });

      return json({
        ok: true,
        already,
        userId,
        shopId: shop.id,
        slug: shop.slug,
        plan,
      });
    }

    return json({ error: 'Action inconnue' }, 400);
  } catch (err) {
    console.error('create-admin:', err);
    return json({ error: err.message || 'Erreur interne' }, 500);
  }
});
