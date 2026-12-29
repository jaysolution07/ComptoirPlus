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

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const body = await req.json();
    const { orderId, stripeSessionId, simulate } = body;
    if (!orderId) return json({ error: 'orderId requis' }, 400);

    const { data: order, error: orderErr } = await supabase
      .from('orders')
      .select('*, shops(*)')
      .eq('id', orderId)
      .single();
    if (orderErr || !order) return json({ error: 'Commande introuvable' }, 404);

    const shop = order.shops;
    if (!shop) return json({ error: 'Boutique introuvable' }, 404);

    if (order.status === 'PAID' || order.status === 'PUSHED_TO_TOPORDER') {
      return json({ ok: true, status: 'PAID' });
    }

    let paymentVerified = false;
    const paymentInfo = {
      provider: '',
      stripeSessionId: '',
      amountCents: Math.round(order.totals.basketPrice * 100),
      name: 'CB',
    };

    if (simulate && Deno.env.get('SIMULATE_PAYMENT') === 'true') {
      paymentVerified = true;
      paymentInfo.provider = 'simulated';
      paymentInfo.name = 'CB';
    } else if (stripeSessionId && Deno.env.get('STRIPE_SECRET_KEY')) {
      const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!);
      const accountId = order.payment?.stripeAccountId || '';
      const session = accountId
        ? await stripe.checkout.sessions.retrieve(stripeSessionId, { stripeAccount: accountId })
        : await stripe.checkout.sessions.retrieve(stripeSessionId);
      const expected = Math.round(Number(order.totals?.basketPrice || 0) * 100);
      const sameOrder = session.metadata?.orderId === order.id;
      const sameSession = !order.payment?.stripeSessionId || order.payment.stripeSessionId === session.id;
      const sameAmount = session.amount_total == null || Math.abs(session.amount_total - expected) <= 1;
      if (session.payment_status === 'paid' && sameOrder && sameSession && sameAmount) {
        paymentVerified = true;
        paymentInfo.provider = 'stripe';
        paymentInfo.stripeSessionId = session.id;
        paymentInfo.stripeAccountId = accountId;
        paymentInfo.amountCents = session.amount_total || paymentInfo.amountCents;
        paymentInfo.name = 'CB';
      }
    }

    if (!paymentVerified) {
      return json({ error: 'Paiement non confirmé' }, 402);
    }

    const mergedPayment = {
      ...(order.payment || {}),
      ...paymentInfo,
      createDateTime: new Date().toISOString(),
    };
    await supabase
      .from('orders')
      .update({ status: 'PAID', payment: mergedPayment })
      .eq('id', order.id);

    return json({ ok: true, status: 'PAID' });
  } catch (err) {
    console.error('confirm-order:', err);
    return json({ error: err.message || 'Erreur interne' }, 500);
  }
});
