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

function round2(x) {
  return Math.round(x * 100) / 100;
}

function saleCents(product) {
  const base = Math.round(Number(product.price_cents) || 0);
  const percent = Math.min(90, Math.max(0, Math.round(Number(product.promo_percent) || 0)));
  if (!percent) return base;
  return Math.max(1, Math.round(base * (100 - percent) / 100));
}

function lineCents(item) {
  if (item.soldBy === 'weight') {
    const grams = item.actualGrams == null ? Number(item.requestedGrams) : Number(item.actualGrams);
    return Math.round(Number(item.unitPriceCents) * grams / 1000);
  }
  return Math.round(Number(item.unitPriceCents) * Number(item.quantity || 0));
}

function cleanComment(value) {
  return String(value || '').replace(/\r\n/g, '\n').trim().slice(0, 280);
}

function makeOrderNumber() {
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(
    d.getDate()
  ).padStart(2, '0')}`;
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `CC-${stamp}-${rand}`;
}

const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const SLOT_RE = /^([01]\d|2[0-3]):(00|30)$/;

function slotMinutes(slot) {
  const [hour, minute] = String(slot).split(':').map(Number);
  return hour * 60 + minute;
}

function slotsInRange(start, end) {
  if (!SLOT_RE.test(String(start || '')) || !SLOT_RE.test(String(end || ''))) return [];
  if (slotMinutes(end) < slotMinutes(start)) return [];
  const slots = [];
  for (let minutes = slotMinutes(start); minutes <= slotMinutes(end); minutes += 30) {
    slots.push(`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`);
  }
  return slots;
}

function parisSlot(date) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Paris',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((part) => [part.type, part.value]));
  const days = { Mon: 'mon', Tue: 'tue', Wed: 'wed', Thu: 'thu', Fri: 'fri', Sat: 'sat', Sun: 'sun' };
  const time = `${String(parts.hour || '').padStart(2, '0')}:${String(parts.minute || '').padStart(2, '0')}`;
  return { day: days[parts.weekday] || '', time };
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function slotStep(pickup) {
  const step = Math.round(Number(pickup?.slotStepMinutes) || 10);
  return [5, 10, 15, 20, 30].includes(step) ? step : 10;
}

function itinerantWeek(pickup) {
  const saved = pickup?.week;
  if (saved && typeof saved === 'object' && DAY_KEYS.some((key) => saved[key])) return saved;
  const slots = [...new Set((pickup?.slots || []).map((slot) => String(slot || '')).filter((slot) => TIME_RE.test(slot)))].sort();
  const ranges = [];
  for (const slot of slots) {
    const last = ranges[ranges.length - 1];
    if (!last || slotMinutes(slot) - slotMinutes(last[1]) > 30) ranges.push([slot, slot]);
    else last[1] = slot;
  }
  if (ranges.length === 1 && ranges[0][0] === ranges[0][1]) {
    const end = Math.min(23 * 60 + 30, slotMinutes(ranges[0][0]) + 30);
    ranges[0][1] = `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
  }
  const week = {};
  for (const key of DAY_KEYS) week[key] = { open: ranges.length > 0, ranges };
  return week;
}

function itinerantSlotAllowed(pickup, date) {
  const when = parisSlot(date);
  if (!when.day || !TIME_RE.test(when.time)) return false;
  const week = itinerantWeek(pickup);
  const day = week[when.day] || {};
  if (!day.open) return false;
  const step = slotStep(pickup);
  const minutes = slotMinutes(when.time);
  return (Array.isArray(day.ranges) ? day.ranges : []).some((range) => {
    if (!TIME_RE.test(String(range?.[0] || '')) || !TIME_RE.test(String(range?.[1] || ''))) return false;
    const start = slotMinutes(range[0]);
    let end = slotMinutes(range[1]);
    if (end === start) end = Math.min(23 * 60 + 30, start + 30);
    return minutes >= start && minutes <= end && (minutes - start) % step === 0;
  });
}

function cartPrepMinutes(products) {
  return products.reduce((max, product) => Math.max(max, Math.max(1, Math.round(Number(product.prep_minutes) || 10))), 0);
}

function slotPieceCapacity(shop) {
  return Math.max(0, Math.min(500, Math.round(Number(shop?.pickup?.maxPerSlot) || 0)));
}

function itemPieces(item) {
  if (!item || item.outOfStock) return 0;
  if (item.soldBy === 'weight') return 1;
  return Math.max(1, Math.round(Number(item.quantity) || 1));
}

function prepMinutes(product) {
  return Math.max(1, Math.round(Number(product?.prep_minutes) || 10));
}

function kitchenPeak(blocks) {
  const events = [];
  for (const block of blocks || []) {
    if (!block?.qty || block.end <= block.start) continue;
    events.push({ t: block.start, d: block.qty });
    events.push({ t: block.end, d: -block.qty });
  }
  events.sort((a, b) => a.t - b.t || a.d - b.d);
  let load = 0;
  let peak = 0;
  for (const event of events) {
    load += event.d;
    if (load > peak) peak = load;
  }
  return peak;
}

function orderBlocks(orders, prepById) {
  const blocks = [];
  for (const order of orders || []) {
    const end = new Date(order.pickup_datetime).getTime();
    if (!Number.isFinite(end)) continue;
    for (const item of order.items || []) {
      const qty = itemPieces(item);
      if (!qty || !item.productId) continue;
      const prep = prepById.get(item.productId) || 10;
      blocks.push({ start: end - prep * 60000, end, qty });
    }
  }
  return blocks;
}

async function kitchenState(supabase, shopId, pickup) {
  const from = new Date(pickup.getTime() - 8 * 3600000).toISOString();
  const to = new Date(pickup.getTime() + 8 * 3600000).toISOString();
  const [{ data: orders, error }, { data: products, error: prepErr }] = await Promise.all([
    supabase
      .from('orders')
      .select('pickup_datetime, items')
      .eq('shop_id', shopId)
      .gte('pickup_datetime', from)
      .lte('pickup_datetime', to)
      .not('status', 'in', '("CANCELLED","FAILED")'),
    supabase.from('products').select('id, prep_minutes').eq('shop_id', shopId),
  ]);
  if (error || prepErr) return { error: error || prepErr };
  const prepById = new Map((products || []).map((product) => [product.id, prepMinutes(product)]));
  return { blocks: orderBlocks(orders, prepById), prepById };
}

function capacityError(shop, blocks) {
  const capacity = slotPieceCapacity(shop);
  if (capacity > 0 && kitchenPeak(blocks) > capacity) {
    return 'Ce créneau est complet. Le suivant vous est proposé.';
  }
  return '';
}

function slotAllowed(pickup, date) {
  const when = parisSlot(date);
  if (!when.day || !SLOT_RE.test(when.time)) return false;
  const week = pickup?.week;
  if (week && typeof week === 'object' && DAY_KEYS.some((key) => week[key])) {
    const day = week[when.day] || {};
    if (!day.open) return false;
    const slots = (Array.isArray(day.ranges) ? day.ranges : []).flatMap((range) => slotsInRange(range?.[0], range?.[1]));
    return slots.includes(when.time);
  }
  const slots = Array.isArray(pickup?.slots) ? pickup.slots : [];
  if (!slots.length) return true;
  return slots.includes(when.time);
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

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
);
const anonClient = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_ANON_KEY')!
);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const body = await req.json();
    const { slug, items, customer, pickupDateTime } = body;

    // Client connecté ? On rattache la commande à son compte (optionnel : invité autorisé)
    let customerId = null;
    const authHeader = req.headers.get('Authorization') || '';
    if (authHeader) {
      const { data, error } = await anonClient.auth.getUser(authHeader.replace('Bearer ', ''));
      if (!error && data.user) customerId = data.user.id;
    }

    if (!slug) return json({ error: 'slug requis' }, 400);
    if (!Array.isArray(items) || items.length === 0) return json({ error: 'Panier vide' }, 400);
    if (!customer?.lastname || !customer?.email) {
      return json({ error: 'Nom et email du client requis' }, 400);
    }

    const { data: shop, error: shopErr } = await supabase
      .from('shops')
      .select('*')
      .eq('slug', slug)
      .eq('is_active', true)
      .single();
    if (shopErr || !shop) return json({ error: 'Boutique introuvable' }, 404);

    // Les prix viennent TOUJOURS de la base (jamais du client)
    const productIds = items.map((i) => i.productId);
    const { data: products, error: prodErr } = await supabase
      .from('products')
      .select('*')
      .in('id', productIds)
      .eq('shop_id', shop.id)
      .eq('available', true);
    if (prodErr || !products || products.length !== productIds.length) {
      return json({ error: 'Certains produits sont indisponibles' }, 400);
    }

    const productMap = new Map(products.map((p) => [p.id, p]));
    const orderItems = [];
    for (const item of items) {
      const product = productMap.get(item.productId);
      if (!product) return json({ error: 'Certains produits sont indisponibles' }, 400);
      const base = {
        productId: product.id,
        codeArticle: product.toporder_product_id || '',
        toporderProductId: product.toporder_product_id || '',
        name: product.name,
        unitPriceCents: saleCents(product),
        vatRate: Number(product.vat_rate),
      };
      if (product.sold_by === 'weight') {
        const grams = Math.round(Number(item.grams));
        if (!Number.isInteger(grams) || grams < 100 || grams > 20000 || grams % 100 !== 0) {
          return json({ error: 'Choisissez un poids entre 100 g et 20 kg, par pas de 100 g.' }, 400);
        }
        orderItems.push({
          ...base,
          soldBy: 'weight',
          measureUnit: 'kg',
          quantity: 1,
          requestedGrams: grams,
          actualGrams: null,
        });
      } else {
        orderItems.push({
          ...base,
          soldBy: 'piece',
          measureUnit: 'U',
          quantity: Math.max(1, parseInt(item.quantity, 10) || 1),
        });
      }
    }

    const basketPrice = round2(orderItems.reduce((sum, item) => sum + lineCents(item), 0) / 100);
    const totalVAT = round2(
      orderItems.reduce((sum, item) => {
        const euros = lineCents(item) / 100;
        const rate = Number(item.vatRate) || 0;
        return sum + euros * (rate / (1 + rate));
      }, 0)
    );

    const pickup = new Date(pickupDateTime);
    if (isNaN(pickup.getTime())) return json({ error: 'Date de retrait invalide' }, 400);
    const itinerant = shop.kind === 'itinerant';
    const leadMs = itinerant
      ? cartPrepMinutes(products) * 60000
      : Math.max(0, Number(shop.pickup?.leadTimeMinutes) || 0) * 60000;
    if (itinerant ? pickup.getTime() < Date.now() + leadMs : pickup.getTime() <= Date.now() + leadMs) {
      return json({ error: 'Ce créneau est trop proche. Choisissez un horaire plus tard.' }, 400);
    }
    if (itinerant ? !itinerantSlotAllowed(shop.pickup, pickup) : !slotAllowed(shop.pickup, pickup)) {
      return json({ error: 'Ce jour ou ce créneau n’est pas ouvert au retrait.' }, 400);
    }
    if (itinerant) {
      const load = await kitchenState(supabase, shop.id, pickup);
      if (load.error) return json({ error: 'Impossible de vérifier le créneau' }, 500);
      const incoming = orderBlocks([{ pickup_datetime: pickup.toISOString(), items: orderItems }], load.prepById);
      const full = capacityError(shop, load.blocks.concat(incoming));
      if (full) return json({ error: full }, 409);
    }
    const maxPerSlot = itinerant ? 0 : Math.round(Number(shop.pickup?.maxPerSlot) || 0);
    if (maxPerSlot > 0) {
      const { count, error: countErr } = await supabase
        .from('orders')
        .select('id', { count: 'exact', head: true })
        .eq('shop_id', shop.id)
        .eq('pickup_datetime', pickup.toISOString())
        .not('status', 'in', '("CANCELLED","FAILED")');
      if (countErr) return json({ error: 'Impossible de vérifier le créneau' }, 500);
      if ((count || 0) >= maxPerSlot) {
        return json({ error: 'Ce créneau est complet. Le suivant vous est proposé.' }, 409);
      }
    }

    // La carte n'est encaissée que sur le compte Stripe de l'artisan, jamais sur celui de Comptoir+.
    let stripeAccountId = '';
    const stripeKey = Deno.env.get('STRIPE_SECRET_KEY') || '';
    if (shop.payment?.online !== false && stripeKey) {
      const { data: payout, error: payoutErr } = await supabase
        .from('shop_payments')
        .select('stripe_account_id, charges_enabled')
        .eq('shop_id', shop.id)
        .maybeSingle();
      if (payoutErr) {
        console.error('shop_payments:', payoutErr);
        return json({ error: 'Impossible de préparer le paiement' }, 500);
      }
      if (payout?.charges_enabled && payout.stripe_account_id) stripeAccountId = payout.stripe_account_id;
    }
    const pickupOnly = products.some((product) => product.sold_by === 'weight' || product.pay_mode === 'pickup');
    const payByCard = Boolean(stripeAccountId) && !pickupOnly;
    const root = payByCard ? pageRoot(body) : '';
    if (payByCard && !root) {
      return json({ error: 'Ouvrez la boutique depuis son adresse web pour payer par carte.' }, 400);
    }

    const { data: order, error: orderErr } = await supabase
      .from('orders')
      .insert({
        shop_id: shop.id,
        customer_id: customerId,
        order_number: makeOrderNumber(),
        status: 'PENDING_PAYMENT',
        channel: 'online',
        comment: cleanComment(body.comment),
        customer: {
          lastname: customer.lastname,
          email: customer.email,
          phone: customer.phone || '',
        },
        items: orderItems,
        totals: { basketPrice, totalVAT },
        pickup_datetime: pickup.toISOString(),
      })
      .select()
      .single();
    if (orderErr || !order) {
      console.error('create order:', orderErr);
      return json({ error: 'Impossible de créer la commande' }, 500);
    }
    if (itinerant) {
      const load = await kitchenState(supabase, shop.id, pickup);
      const full = load.error ? 'Impossible de vérifier le créneau' : capacityError(shop, load.blocks);
      if (full) {
        await supabase.from('orders').delete().eq('id', order.id);
        return json({ error: full }, load.error ? 500 : 409);
      }
    } else if (maxPerSlot > 0) {
      const { count, error: countErr } = await supabase
        .from('orders')
        .select('id', { count: 'exact', head: true })
        .eq('shop_id', shop.id)
        .eq('pickup_datetime', pickup.toISOString())
        .not('status', 'in', '("CANCELLED","FAILED")');
      if (countErr || (count || 0) > maxPerSlot) {
        await supabase.from('orders').delete().eq('id', order.id);
        return json({ error: 'Ce créneau est complet. Le suivant vous est proposé.' }, countErr ? 500 : 409);
      }
    }

    let checkoutUrl = null;
    if (payByCard) {
      try {
        const stripe = new Stripe(stripeKey);
        const session = await stripe.checkout.sessions.create(
          {
            mode: 'payment',
            locale: 'fr',
            customer_email: order.customer.email || undefined,
            line_items: orderItems.map((item) => ({
              price_data: {
                currency: 'eur',
                product_data: { name: item.name },
                unit_amount: Math.round(item.unitPriceCents),
              },
              quantity: item.quantity,
            })),
            metadata: { orderId: order.id, shopId: shop.id, stripeAccountId },
            payment_intent_data: {
              metadata: { orderId: order.id, shopId: shop.id },
            },
            success_url: `${root}?session_id={CHECKOUT_SESSION_ID}#/confirmation/${order.id}`,
            cancel_url: `${root}#/boutique/${encodeURIComponent(slug)}`,
          },
          { stripeAccount: stripeAccountId }
        );
        checkoutUrl = session.url;
        await supabase
          .from('orders')
          .update({
            payment: {
              provider: 'stripe',
              stripeSessionId: session.id,
              stripeAccountId,
              name: 'CB',
            },
          })
          .eq('id', order.id);
      } catch (err) {
        console.error('checkout:', err);
        await supabase.from('orders').delete().eq('id', order.id);
        return json({ error: 'Le paiement par carte n’a pas pu démarrer. Réessayez dans un instant.' }, 502);
      }
    } else {
      await supabase
        .from('orders')
        .update({ payment: { provider: 'pickup', name: 'Au retrait' } })
        .eq('id', order.id);
    }

    return json(
      {
        orderId: order.id,
        orderNumber: order.order_number,
        checkoutUrl,
        payAtPickup: !checkoutUrl,
        status: order.status,
      },
      201
    );
  } catch (err) {
    console.error('create-order:', err);
    return json({ error: err.message || 'Erreur interne' }, 500);
  }
});