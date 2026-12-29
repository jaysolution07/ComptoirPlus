import { createClient } from 'jsr:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

function round2(value) {
  return Math.round(value * 100) / 100;
}

function saleCents(product) {
  const base = Math.round(Number(product.price_cents) || 0);
  const percent = Math.min(90, Math.max(0, Math.round(Number(product.promo_percent) || 0)));
  if (!percent) return base;
  return Math.max(1, Math.round(base * (100 - percent) / 100));
}

function cleanComment(value) {
  return String(value || '').replace(/\r\n/g, '\n').trim().slice(0, 280);
}

function cleanNote(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

function makeOrderNumber() {
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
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
  const dayKeys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  if (saved && typeof saved === 'object' && dayKeys.some((key) => saved[key])) return saved;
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
  for (const key of dayKeys) week[key] = { open: ranges.length > 0, ranges };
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

async function kitchenState(admin, shopId, pickup) {
  const from = new Date(pickup.getTime() - 8 * 3600000).toISOString();
  const to = new Date(pickup.getTime() + 8 * 3600000).toISOString();
  const [{ data: orders, error }, { data: products, error: prepErr }] = await Promise.all([
    admin
      .from('orders')
      .select('pickup_datetime, items')
      .eq('shop_id', shopId)
      .gte('pickup_datetime', from)
      .lte('pickup_datetime', to)
      .not('status', 'in', '("CANCELLED","FAILED")'),
    admin.from('products').select('id, prep_minutes').eq('shop_id', shopId),
  ]);
  if (error || prepErr) return { error: error || prepErr };
  const prepById = new Map((products || []).map((product) => [product.id, prepMinutes(product)]));
  return { blocks: orderBlocks(orders, prepById), prepById };
}

function capacityError(shop, blocks) {
  const capacity = slotPieceCapacity(shop);
  if (capacity > 0 && kitchenPeak(blocks) > capacity) return 'Ce créneau est complet.';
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

function lineCents(item) {
  if (item.outOfStock) return 0;
  if (item.soldBy === 'weight') {
    const grams = item.actualGrams == null ? Number(item.requestedGrams) : Number(item.actualGrams);
    return Math.round(Number(item.unitPriceCents) * grams / 1000);
  }
  return Math.round(Number(item.unitPriceCents) * Number(item.quantity || 0));
}

function itemStockQty(item) {
  if (!item || item.outOfStock) return 0;
  if (item.soldBy === 'weight') {
    const grams = item.actualGrams == null ? Number(item.requestedGrams) : Number(item.actualGrams);
    return (Number(grams) || 0) / 1000;
  }
  return Number(item.quantity) || 0;
}

function orderIsPrepared(order) {
  return Boolean(order?.handled) && order.status !== 'CANCELLED' && order.status !== 'FAILED';
}

async function applyStockDeltas(shopId, deltas) {
  const updated = [];
  for (const [productId, delta] of deltas) {
    if (!delta) continue;
    const { data: product, error } = await admin
      .from('products')
      .select('id, stock_tracked, stock_qty')
      .eq('id', productId)
      .eq('shop_id', shopId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!product?.stock_tracked) continue;
    const next = Math.round((Number(product.stock_qty) + delta) * 1000) / 1000;
    const { error: saveErr } = await admin
      .from('products')
      .update({ stock_qty: next })
      .eq('id', productId)
      .eq('shop_id', shopId);
    if (saveErr) throw new Error(saveErr.message);
    updated.push({ id: productId, stock_qty: next });
  }
  return updated;
}

async function movePreparedStock(shopId, items, direction) {
  const deltas = new Map();
  for (const item of items || []) {
    const qty = itemStockQty(item);
    if (!qty || !item.productId) continue;
    deltas.set(item.productId, (deltas.get(item.productId) || 0) + qty * direction);
  }
  return applyStockDeltas(shopId, deltas);
}

function orderTotals(items) {
  const basketPrice = round2(items.reduce((sum, item) => sum + lineCents(item), 0) / 100);
  const totalVAT = round2(items.reduce((sum, item) => {
    const euros = lineCents(item) / 100;
    const rate = Number(item.vatRate) || 0;
    return sum + euros * (rate / (1 + rate));
  }, 0));
  return { basketPrice, totalVAT };
}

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
  return { user: data.user, profile, shopId: profile.shop_id };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const ctx = await requireAdmin(req);
  if (!ctx) return json({ error: 'Non autorisé (compte admin requis)' }, 401);
  const { data: billed } = await admin.from('shops').select('billing').eq('id', ctx.shopId).maybeSingle();
  if (billed?.billing?.status === 'cancelled') return json({ error: 'Abonnement arrêté. La boutique est fermée.' }, 403);

  try {
    const body = await req.json().catch(() => ({}));
    const action = body.action || 'list';

    if (action === 'list') {
      let query = admin
        .from('orders')
        .select('*')
        .eq('shop_id', ctx.shopId)
        .order('created_at', { ascending: false });
      if (body.status) query = query.eq('status', body.status);
      const { data: orders, error } = await query.limit(200);
      if (error) return json({ error: error.message }, 500);
      return json({ orders });
    }

    if (action === 'status') {
      const orderId = String(body.orderId || '');
      const states = {
        pending: { status: 'PENDING_PAYMENT', handled: false },
        confirmed: { status: 'PAID', handled: false },
        prepared: { status: 'PAID', handled: true },
        cancelled: { status: 'CANCELLED', handled: false },
      };
      const next = states[String(body.state || '')];
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId) || !next) {
        return json({ error: 'Statut impossible à enregistrer' }, 400);
      }
      const { data: current, error: readErr } = await admin
        .from('orders')
        .select('id, status, handled, items')
        .eq('id', orderId)
        .eq('shop_id', ctx.shopId)
        .maybeSingle();
      if (readErr) return json({ error: readErr.message }, 500);
      if (!current) return json({ error: 'Commande introuvable' }, 404);
      const willPrepared = next.handled && next.status === 'PAID';
      let stock = [];
      if (orderIsPrepared(current) !== willPrepared) {
        try {
          stock = await movePreparedStock(ctx.shopId, current.items, willPrepared ? -1 : 1);
        } catch (err) {
          return json({ error: err.message || 'Impossible de mettre à jour le stock' }, 500);
        }
      }
      const { data, error } = await admin
        .from('orders')
        .update({ ...next, updated_at: new Date().toISOString() })
        .eq('id', orderId)
        .eq('shop_id', ctx.shopId)
        .select('id, status, handled')
        .maybeSingle();
      if (error || !data) {
        if (orderIsPrepared(current) !== willPrepared) {
          try { await movePreparedStock(ctx.shopId, current.items, willPrepared ? 1 : -1); } catch { /* le stock est recalculé au prochain passage */ }
        }
        if (error) return json({ error: error.message }, 500);
        return json({ error: 'Commande introuvable' }, 404);
      }
      return json({ ok: true, status: data.status, handled: data.handled, stock });
    }

    if (action === 'weight') {
      const orderId = String(body.orderId || '');
      const productId = String(body.productId || '');
      const grams = Math.round(Number(body.grams));
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuid.test(orderId) || !uuid.test(productId) || !Number.isInteger(grams) || grams < 1 || grams > 50000) {
        return json({ error: 'Indiquez le poids servi en kilos, par exemple 1,100' }, 400);
      }
      const { data: order, error } = await admin
        .from('orders')
        .select('id, items, handled, status')
        .eq('id', orderId)
        .eq('shop_id', ctx.shopId)
        .maybeSingle();
      if (error) return json({ error: error.message }, 500);
      if (!order) return json({ error: 'Commande introuvable' }, 404);
      const items = (Array.isArray(order.items) ? order.items : []).map((item) => ({ ...item }));
      const target = items.find((item) => item.productId === productId && item.soldBy === 'weight');
      if (!target) return json({ error: 'Cet article n’est pas vendu au poids' }, 400);
      const before = itemStockQty(target);
      target.actualGrams = grams;
      const after = itemStockQty(target);
      let stock = [];
      if (orderIsPrepared(order) && before !== after) {
        try {
          stock = await applyStockDeltas(ctx.shopId, new Map([[productId, before - after]]));
        } catch (err) {
          return json({ error: err.message || 'Impossible de mettre à jour le stock' }, 500);
        }
      }
      const totals = orderTotals(items);
      const { error: saveErr } = await admin
        .from('orders')
        .update({ items, totals, updated_at: new Date().toISOString() })
        .eq('id', orderId)
        .eq('shop_id', ctx.shopId);
      if (saveErr) return json({ error: saveErr.message }, 500);
      return json({ ok: true, totals, stock });
    }

    if (action === 'stock') {
      const orderId = String(body.orderId || '');
      const index = Number(body.index);
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuid.test(orderId) || !Number.isInteger(index) || index < 0) {
        return json({ error: 'Article introuvable' }, 400);
      }
      const { data: order, error } = await admin
        .from('orders')
        .select('id, items, handled, status')
        .eq('id', orderId)
        .eq('shop_id', ctx.shopId)
        .maybeSingle();
      if (error) return json({ error: error.message }, 500);
      if (!order) return json({ error: 'Commande introuvable' }, 404);
      const items = (Array.isArray(order.items) ? order.items : []).map((item) => ({ ...item }));
      if (!items[index]) return json({ error: 'Article introuvable' }, 404);
      const before = itemStockQty(items[index]);
      items[index].outOfStock = Boolean(body.outOfStock);
      const after = itemStockQty(items[index]);
      let stock = [];
      if (orderIsPrepared(order) && before !== after) {
        try {
          stock = await applyStockDeltas(ctx.shopId, new Map([[items[index].productId, before - after]]));
        } catch (err) {
          return json({ error: err.message || 'Impossible de mettre à jour le stock' }, 500);
        }
      }
      const totals = orderTotals(items);
      const { error: saveErr } = await admin
        .from('orders')
        .update({ items, totals, updated_at: new Date().toISOString() })
        .eq('id', orderId)
        .eq('shop_id', ctx.shopId);
      if (saveErr) return json({ error: saveErr.message }, 500);
      return json({ ok: true, totals, stock });
    }

    if (action === 'handled') {
      const orderId = String(body.orderId || '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)) {
        return json({ error: 'Commande introuvable' }, 400);
      }
      const { data, error } = await admin
        .from('orders')
        .update({ handled: Boolean(body.handled), updated_at: new Date().toISOString() })
        .eq('id', orderId)
        .eq('shop_id', ctx.shopId)
        .select('id, handled')
        .maybeSingle();
      if (error) return json({ error: error.message }, 500);
      if (!data) return json({ error: 'Commande introuvable' }, 404);
      return json({ ok: true, handled: data.handled });
    }

    if (action === 'phone') {
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const name = String(body.customer?.lastname || '').trim().slice(0, 80);
      const phone = String(body.customer?.phone || '').trim().slice(0, 30);
      const email = String(body.customer?.email || '').trim().slice(0, 120);
      const comment = cleanComment(body.comment);
      if (name.length < 2) return json({ error: 'Indiquez le nom du client.' }, 400);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'Email invalide.' }, 400);
      if (!Array.isArray(body.items) || !body.items.length) return json({ error: 'Ajoutez au moins un article.' }, 400);

      const { data: shop, error: shopErr } = await admin
        .from('shops')
        .select('id, pickup, kind')
        .eq('id', ctx.shopId)
        .single();
      if (shopErr || !shop) return json({ error: 'Boutique introuvable' }, 500);

      const ids = [...new Set(body.items.map((item) => String(item.productId || '')).filter((id) => uuid.test(id)))];
      if (!ids.length) return json({ error: 'Ajoutez au moins un article.' }, 400);
      const { data: products, error: prodErr } = await admin
        .from('products')
        .select('*')
        .in('id', ids)
        .eq('shop_id', ctx.shopId);
      if (prodErr) return json({ error: prodErr.message }, 500);
      const productMap = new Map((products || []).map((product) => [product.id, product]));
      const merged = new Map();
      for (const item of body.items) {
        const product = productMap.get(String(item.productId || ''));
        if (!product) return json({ error: 'Un article est introuvable.' }, 400);
        const current = merged.get(product.id) || { product, quantity: 0, grams: 0, notes: [] };
        const note = cleanNote(item.note);
        if (note && !current.notes.includes(note)) current.notes.push(note);
        if (product.sold_by === 'weight') {
          const grams = Math.round(Number(item.grams));
          if (!Number.isInteger(grams) || grams < 1 || grams > 50000) {
            return json({ error: `Indiquez le poids de « ${product.name} » en kilos, par exemple 1,2.` }, 400);
          }
          current.grams += grams;
        } else {
          const quantity = Math.round(Number(item.quantity));
          if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
            return json({ error: `Indiquez la quantité de « ${product.name} ».` }, 400);
          }
          current.quantity += quantity;
        }
        if (current.grams > 50000 || current.quantity > 999) {
          return json({ error: `La quantité de « ${product.name} » est trop élevée.` }, 400);
        }
        merged.set(product.id, current);
      }

      const orderItems = [...merged.values()].map(({ product, quantity, grams, notes }) => {
        const note = cleanNote((notes || []).join(' · '));
        const base = {
          productId: product.id,
          codeArticle: product.toporder_product_id || '',
          toporderProductId: product.toporder_product_id || '',
          name: product.name,
          unitPriceCents: saleCents(product),
          vatRate: Number(product.vat_rate),
          ...(note ? { note } : {}),
        };
        if (product.sold_by === 'weight') {
          return {
            ...base,
            soldBy: 'weight',
            measureUnit: 'kg',
            quantity: 1,
            requestedGrams: grams,
            actualGrams: null,
          };
        }
        return { ...base, soldBy: 'piece', measureUnit: 'U', quantity };
      });

      const pickup = new Date(body.pickupDateTime);
      if (Number.isNaN(pickup.getTime())) return json({ error: 'Choisissez un créneau.' }, 400);
      if (pickup.getTime() < Date.now() - 12 * 3600000) return json({ error: 'Ce créneau est déjà passé.' }, 400);
      if (pickup.getTime() > Date.now() + 60 * 86400000) return json({ error: 'Choisissez un créneau dans les 60 jours.' }, 400);
      const itinerant = shop.kind === 'itinerant';
      if (itinerant ? !itinerantSlotAllowed(shop.pickup, pickup) : !slotAllowed(shop.pickup, pickup)) {
        return json({ error: 'Ce jour ou ce créneau n’est pas ouvert au retrait.' }, 400);
      }
      if (itinerant && pickup.getTime() >= Date.now()) {
        const leadMs = [...productMap.values()].reduce((max, product) => Math.max(max, prepMinutes(product)), 0) * 60000;
        if (pickup.getTime() < Date.now() + leadMs) {
          return json({ error: 'Ce créneau est trop proche pour le temps de préparation.' }, 400);
        }
      }
      if (itinerant) {
        const load = await kitchenState(admin, shop.id, pickup);
        if (load.error) return json({ error: 'Impossible de vérifier le créneau' }, 500);
        const incoming = orderBlocks([{ pickup_datetime: pickup.toISOString(), items: orderItems }], load.prepById);
        const full = capacityError(shop, load.blocks.concat(incoming));
        if (full) return json({ error: full }, 409);
      }
      const maxPerSlot = itinerant ? 0 : Math.round(Number(shop.pickup?.maxPerSlot) || 0);
      if (maxPerSlot > 0) {
        const { count, error: countErr } = await admin
          .from('orders')
          .select('id', { count: 'exact', head: true })
          .eq('shop_id', ctx.shopId)
          .eq('pickup_datetime', pickup.toISOString())
          .not('status', 'in', '("CANCELLED","FAILED")');
        if (countErr) return json({ error: 'Impossible de vérifier le créneau' }, 500);
        if ((count || 0) >= maxPerSlot) return json({ error: 'Ce créneau est complet.' }, 409);
      }

      const { data: order, error: orderErr } = await admin
        .from('orders')
        .insert({
          shop_id: ctx.shopId,
          order_number: makeOrderNumber(),
          status: 'PAID',
          handled: false,
          channel: 'phone',
          comment,
          customer: { lastname: name, email, phone },
          items: orderItems,
          totals: orderTotals(orderItems),
          payment: { provider: 'pickup', name: 'Téléphone' },
          pickup_datetime: pickup.toISOString(),
        })
        .select()
        .single();
      if (orderErr || !order) return json({ error: 'Impossible d’enregistrer la commande' }, 500);
      return json({ order }, 201);
    }

    return json({ error: 'Action inconnue' }, 400);
  } catch (err) {
    console.error('admin-orders:', err);
    return json({ error: err.message || 'Erreur interne' }, 500);
  }
});