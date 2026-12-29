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
  Deno.env.get('SUPABASE_ANON_KEY')!
);
const admin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPEN = ['PENDING_PAYMENT', 'PAID', 'PUSHED_TO_TOPORDER'];

function stripeOptions(accountId) {
  return accountId ? { stripeAccount: accountId } : undefined;
}

async function refundCard(order) {
  const payment = order.payment || {};
  if (payment.provider !== 'stripe' || !payment.stripeSessionId) return { refunded: false, payment };
  const key = Deno.env.get('STRIPE_SECRET_KEY') || '';
  const paid = order.status === 'PAID' || order.status === 'PUSHED_TO_TOPORDER';
  if (!key) {
    if (paid) {
      const error = new Error('Le remboursement automatique n’est pas disponible pour le moment. Contactez la boutique.');
      error.status = 503;
      throw error;
    }
    return { refunded: false, payment };
  }

  const stripe = new Stripe(key);
  const accountId = payment.stripeAccountId || '';
  const options = stripeOptions(accountId);
  const session = options
    ? await stripe.checkout.sessions.retrieve(payment.stripeSessionId, options)
    : await stripe.checkout.sessions.retrieve(payment.stripeSessionId);

  if (session.payment_status !== 'paid') {
    if (session.status === 'open') {
      try {
        if (options) await stripe.checkout.sessions.expire(session.id, {}, options);
        else await stripe.checkout.sessions.expire(session.id);
      } catch (err) {
        console.error('expire session:', err?.message || err);
      }
    }
    return { refunded: false, payment };
  }

  const intent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
  if (!intent) {
    const error = new Error('Le paiement n’a pas pu être retrouvé. Contactez la boutique.');
    error.status = 502;
    throw error;
  }

  let refund;
  try {
    refund = await stripe.refunds.create(
      { payment_intent: intent, metadata: { orderId: order.id } },
      { ...(options || {}), idempotencyKey: `cancel-${order.id}` }
    );
  } catch (err) {
    if (err?.code !== 'charge_already_refunded') throw err;
    refund = { id: payment.refundId || '', status: 'succeeded' };
  }
  if (refund.status === 'failed') {
    const error = new Error('Le remboursement a échoué. Contactez la boutique.');
    error.status = 502;
    throw error;
  }

  return {
    refunded: true,
    payment: {
      ...payment,
      refundId: refund.id || payment.refundId || '',
      refundedAt: new Date().toISOString(),
    },
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const authHeader = req.headers.get('Authorization') || '';
  const { data, error: authError } = await anonClient.auth.getUser(authHeader.replace('Bearer ', ''));
  if (authError || !data.user) return json({ error: 'Connexion requise' }, 401);

  try {
    const body = await req.json().catch(() => ({}));
    const orderId = String(body.orderId || '');
    if (!UUID.test(orderId)) return json({ error: 'Commande introuvable' }, 400);

    const { data: order, error } = await admin
      .from('orders')
      .select('id, status, handled, customer_id, pickup_datetime, payment')
      .eq('id', orderId)
      .maybeSingle();
    if (error) return json({ error: error.message }, 500);
    if (!order || order.customer_id !== data.user.id) return json({ error: 'Commande introuvable' }, 404);
    if (order.status === 'CANCELLED') {
      return json({ ok: true, status: 'CANCELLED', refunded: Boolean(order.payment?.refundId) });
    }
    if (order.handled || !OPEN.includes(order.status)) {
      return json({ error: 'Cette commande est déjà préparée. Contactez la boutique.' }, 409);
    }
    const pickup = new Date(order.pickup_datetime).getTime();
    if (!Number.isFinite(pickup) || pickup <= Date.now()) {
      return json({ error: 'Le créneau de retrait a commencé. Contactez la boutique.' }, 409);
    }

    const card = await refundCard(order);
    const payment = {
      ...card.payment,
      cancelledBy: 'customer',
      cancelledAt: new Date().toISOString(),
    };
    const patch = {
      status: 'CANCELLED',
      handled: false,
      payment,
      updated_at: payment.cancelledAt,
    };
    let { data: saved, error: saveError } = await admin
      .from('orders')
      .update(patch)
      .eq('id', order.id)
      .eq('customer_id', data.user.id)
      .eq('handled', false)
      .in('status', OPEN)
      .select('id, status')
      .maybeSingle();
    if (saveError) return json({ error: saveError.message }, 500);
    if (!saved && card.refunded) {
      const retry = await admin
        .from('orders')
        .update(patch)
        .eq('id', order.id)
        .eq('customer_id', data.user.id)
        .select('id, status')
        .maybeSingle();
      saved = retry.data;
      if (retry.error) return json({ error: retry.error.message }, 500);
    }
    if (!saved) {
      const { data: fresh } = await admin
        .from('orders')
        .select('status, handled')
        .eq('id', order.id)
        .maybeSingle();
      if (fresh?.status === 'CANCELLED') return json({ ok: true, status: 'CANCELLED', refunded: card.refunded });
      if (fresh?.handled) return json({ error: 'Cette commande est déjà préparée. Contactez la boutique.' }, 409);
      return json({ error: 'Cette commande ne peut plus être annulée.' }, 409);
    }
    return json({ ok: true, status: 'CANCELLED', refunded: card.refunded });
  } catch (err) {
    console.error('cancel-order:', err);
    return json({ error: err.message || 'Erreur interne' }, err.status || 500);
  }
});
