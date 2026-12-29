import { createClient } from 'jsr:@supabase/supabase-js@2';
import Stripe from 'npm:stripe@^16.12.0';

// Webhook Connect (connect: true côté Stripe) : les paiements sont créés
// sur le compte de l'artisan, donc les événements arrivent comme événements Connect.
// Événements utiles : checkout.session.completed,
// checkout.session.async_payment_succeeded, account.updated.

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
);

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function setCardReady(shopId, ready) {
  const { data: shop, error } = await supabase.from('shops').select('payment').eq('id', shopId).single();
  if (error || !shop) return;
  const payment = {
    ...(shop.payment || {}),
    online: shop.payment?.online !== false,
    currency: shop.payment?.currency || 'EUR',
    cardReady: Boolean(ready),
  };
  await supabase.from('shops').update({ payment }).eq('id', shopId);
}

async function markPaid(session) {
  const orderId = session?.metadata?.orderId || '';
  if (!orderId) return;
  const { data: order } = await supabase.from('orders').select('id, status, totals, payment').eq('id', orderId).maybeSingle();
  if (!order || order.status === 'PAID' || order.status === 'PUSHED_TO_TOPORDER') return;
  if (session.payment_status !== 'paid') return;

  const expected = Math.round(Number(order.totals?.basketPrice || 0) * 100);
  if (session.amount_total != null && Math.abs(session.amount_total - expected) > 1) {
    console.error('stripe-webhook: montant inattendu', orderId);
    return;
  }
  if (order.payment?.stripeSessionId && order.payment.stripeSessionId !== session.id) {
    console.error('stripe-webhook: session inattendue', orderId);
    return;
  }

  await supabase
    .from('orders')
    .update({
      status: 'PAID',
      payment: {
        ...(order.payment || {}),
        provider: 'stripe',
        stripeSessionId: session.id,
        stripeAccountId: session.metadata?.stripeAccountId || order.payment?.stripeAccountId || '',
        amountCents: session.amount_total || expected,
        name: 'CB',
        createDateTime: new Date().toISOString(),
      },
    })
    .eq('id', order.id)
    .eq('status', 'PENDING_PAYMENT');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { status: 204 });

  const secret = Deno.env.get('STRIPE_WEBHOOK_SECRET') || '';
  const key = Deno.env.get('STRIPE_SECRET_KEY') || '';
  if (!secret || !key) return json({ error: 'Webhook Stripe non configuré' }, 503);

  const signature = req.headers.get('stripe-signature') || '';
  const payload = await req.text();
  const stripe = new Stripe(key);

  let event;
  try {
    event = await stripe.webhooks.constructEventAsync(payload, signature, secret);
  } catch (err) {
    console.error('stripe-webhook signature:', err?.message || err);
    return json({ error: 'Signature invalide' }, 400);
  }

  try {
    if (event.type === 'account.updated') {
      const account = event.data.object;
      const { data: rows } = await supabase
        .from('shop_payments')
        .select('shop_id')
        .eq('stripe_account_id', account.id);
      for (const row of rows || []) {
        await supabase
          .from('shop_payments')
          .update({
            charges_enabled: Boolean(account.charges_enabled),
            payouts_enabled: Boolean(account.payouts_enabled),
            details_submitted: Boolean(account.details_submitted),
            updated_at: new Date().toISOString(),
          })
          .eq('shop_id', row.shop_id);
        await setCardReady(row.shop_id, account.charges_enabled);
      }
      return json({ ok: true });
    }

    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      await markPaid(event.data.object);
      return json({ ok: true });
    }

    if (event.type === 'customer.subscription.deleted' || event.type === 'customer.subscription.updated') {
      const subscription = event.data.object;
      const subscriptionId = String(subscription?.id || '');
      const status = String(subscription?.status || '');
      const closed = event.type === 'customer.subscription.deleted' || ['canceled', 'unpaid', 'incomplete_expired'].includes(status);
      if (subscriptionId && closed) {
        const { data: shops } = await supabase.from('shops').select('id, billing');
        const shop = (shops || []).find((row) => row?.billing?.stripeSubscriptionId === subscriptionId);
        if (shop) {
          await supabase.from('shops').update({
            is_active: false,
            billing: {
              ...(shop.billing || {}),
              status: 'cancelled',
              cancelledAt: new Date().toISOString(),
            },
          }).eq('id', shop.id);
        }
      }
      return json({ ok: true });
    }

    return json({ ok: true, ignored: true });
  } catch (err) {
    console.error('stripe-webhook:', err);
    return json({ error: err.message || 'Erreur interne' }, 500);
  }
});
