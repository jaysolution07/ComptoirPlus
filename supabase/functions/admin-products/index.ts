import { createClient } from 'jsr:@supabase/supabase-js@2';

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

const PROMO_CATEGORY = 'Promotion';
const ALLERGEN_CODES = new Set([
  'gluten', 'crustaces', 'oeufs', 'poissons', 'arachides', 'soja', 'lait',
  'fruits-a-coque', 'celeri', 'moutarde', 'sesame', 'sulfites', 'lupin', 'mollusques',
]);

function euroCents(raw) {
  const text = String(raw ?? '').trim().replace(/\s/g, '').replace(/€/g, '').replace(',', '.');
  if (!text) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0 || value > 100000) return null;
  return Math.round(value * 100);
}

function cleanAllergens(value) {
  if (!Array.isArray(value)) return null;
  const codes = [...new Set(value.map((item) => String(item || '').trim()))];
  if (codes.includes('aucun')) return ['aucun'];
  const known = codes.filter((code) => ALLERGEN_CODES.has(code));
  return known.length ? known : null;
}

function cleanKitchen(body) {
  const update = {};
  if (body.prep_minutes !== undefined) {
    const minutes = Math.round(Number(body.prep_minutes));
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 240) {
      return { error: 'Le temps de préparation va de 1 à 240 minutes.' };
    }
    update.prep_minutes = minutes;
  }
  if (body.slot_capacity !== undefined) {
    const capacity = Math.round(Number(body.slot_capacity) || 0);
    if (!Number.isFinite(capacity) || capacity < 0 || capacity > 500) {
      return { error: 'Le nombre de pièces par créneau va de 1 à 500, ou reste vide.' };
    }
    update.slot_capacity = capacity;
  }
  return update;
}

function cleanStock(soldBy, body) {
  if (body.stock_tracked === undefined && body.stock_qty === undefined) return null;
  const on = body.stock_tracked === true || body.stock_tracked === 'true';
  if (!on) return { stock_tracked: false, stock_qty: 0 };
  const raw = String(body.stock_qty ?? '').trim().replace(/\s/g, '').replace(',', '.');
  if (!raw) return { error: 'Indiquez la quantité en stock, ou décochez le suivi.' };
  const value = Number(raw);
  if (!Number.isFinite(value) || value < -100000 || value > 100000) {
    return { error: soldBy === 'weight'
      ? 'Le stock en kilos doit être un nombre, par exemple 5,2.'
      : 'Le stock en pièces doit être un nombre entier.' };
  }
  if (soldBy === 'weight') {
    if (value > 10000) return { error: 'Le stock ne peut pas dépasser 10 000 kg.' };
    return { stock_tracked: true, stock_qty: Math.round(value * 1000) / 1000 };
  }
  if (Math.abs(value - Math.round(value)) > 0.001) return { error: 'Le stock à la pièce est un nombre entier.' };
  const pieces = Math.round(value);
  if (pieces > 100000) return { error: 'Le stock ne peut pas dépasser 100 000 pièces.' };
  return { stock_tracked: true, stock_qty: pieces };
}

function payMode(soldBy, requested) {
  if (soldBy === 'weight') return 'pickup';
  return requested === 'pickup' ? 'pickup' : 'card';
}

const LABEL_TEXT = ['ingredients', 'origin', 'storage'];
const NUTRITION_KEYS = ['energyKj', 'energyKcal', 'fat', 'saturates', 'carbs', 'sugars', 'protein', 'salt', 'fibre'];
const NUTRITION_REQUIRED = ['energyKj', 'energyKcal', 'fat', 'saturates', 'carbs', 'sugars', 'protein', 'salt'];

function cleanAmount(value) {
  const raw = String(value ?? '').trim().replace(/\s/g, '').replace(',', '.');
  if (!raw) return '';
  if (!/^\d+(\.\d{1,3})?$/.test(raw)) return null;
  const number = Number(raw);
  if (!Number.isFinite(number) || number < 0 || number > 100000) return null;
  return String(Math.round(number * 1000) / 1000);
}

function cleanNutrition(value) {
  if (value == null || value === '' || value === false) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { error: 'Les valeurs nutritionnelles doivent être saisies dans le tableau.' };
  }
  const nutrition = { basis: value.basis === '100ml' ? '100ml' : '100g' };
  for (const key of NUTRITION_KEYS) {
    const amount = cleanAmount(value[key]);
    if (amount == null) return { error: 'Une valeur nutritionnelle n’est pas un nombre.' };
    nutrition[key] = amount;
  }
  const filled = NUTRITION_REQUIRED.some((key) => nutrition[key] !== '') || nutrition.fibre !== '';
  if (!filled) return null;
  if (NUTRITION_REQUIRED.some((key) => nutrition[key] === '')) {
    return { error: 'Renseignez l’énergie (kJ et kcal), les matières grasses, les acides gras saturés, les glucides, les sucres, les protéines et le sel. Les fibres sont facultatives.' };
  }
  return nutrition;
}

function cleanBadges(value) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(value) ? value : []) {
    const text = String(item || '').trim().replace(/\s+/g, ' ').slice(0, 24);
    const key = text.toLocaleLowerCase('fr');
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= 8) break;
  }
  return out;
}

function cleanLabel(value) {
  const source = value && typeof value === 'object' ? value : {};
  const label = {};
  for (const field of LABEL_TEXT) label[field] = String(source[field] || '').trim().slice(0, 2000);
  const nutrition = cleanNutrition(source.nutrition);
  if (nutrition?.error) return nutrition;
  label.nutrition = nutrition;
  label.badges = cleanBadges(source.badges);
  return label;
}

function promoPercent(value) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(90, number);
}

function applyPromo(existing, incoming) {
  const percent = incoming.promo_percent !== undefined
    ? promoPercent(incoming.promo_percent)
    : promoPercent(existing?.promo_percent);
  let category = incoming.category !== undefined
    ? String(incoming.category || '').trim()
    : String(existing?.category || '').trim();
  let shelf = String(existing?.shelf_category || '').trim();
  if (percent > 0) {
    if (category && category.toLowerCase() !== 'promotion') shelf = category;
    else if (!shelf) {
      const previous = String(existing?.category || '').trim();
      if (previous && previous.toLowerCase() !== 'promotion') shelf = previous;
    }
    category = PROMO_CATEGORY;
  } else {
    if (category.toLowerCase() === 'promotion') category = shelf;
    shelf = '';
  }
  return { promo_percent: percent, category, shelf_category: shelf };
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
    const p = body.product || {};

    if (action === 'list') {
      const { data: products, error } = await admin
        .from('products')
        .select('*')
        .eq('shop_id', ctx.shopId)
        .order('category')
        .order('name');
      if (error) return json({ error: error.message }, 500);
      return json({ products });
    }

    if (action === 'create') {
      if (!p.name || p.price_cents == null || Number.isNaN(Number(p.price_cents)) || Number(p.price_cents) < 0) {
        return json({ error: 'Nom et prix requis' }, 400);
      }
      const promo = applyPromo(null, p);
      const allergens = cleanAllergens(p.allergens);
      if (!allergens) return json({ error: 'Indiquez les allergènes, ou cochez « Aucun allergène ».' }, 400);
      const label = cleanLabel(p.label);
      if (label?.error) return json({ error: label.error }, 400);
      const soldBy = p.sold_by === 'weight' ? 'weight' : 'piece';
      const stock = cleanStock(soldBy, p);
      if (stock?.error) return json({ error: stock.error }, 400);
      const kitchen = cleanKitchen(p);
      if (kitchen?.error) return json({ error: kitchen.error }, 400);
      const { data: product, error } = await admin
        .from('products')
        .insert({
          shop_id: ctx.shopId,
          name: p.name,
          description: p.description || '',
          price_cents: Math.round(Number(p.price_cents)),
          vat_rate: Number(p.vat_rate ?? 0.055),
          image_url: p.image_url || '',
          category: promo.category,
          shelf_category: promo.shelf_category,
          promo_percent: promo.promo_percent,
          sold_by: soldBy,
          pay_mode: payMode(soldBy, p.pay_mode),
          allergens,
          label,
          available: p.available !== false,
          toporder_product_id: p.toporder_product_id || '',
          stock_tracked: stock ? stock.stock_tracked : false,
          stock_qty: stock ? stock.stock_qty : 0,
          prep_minutes: kitchen.prep_minutes ?? 10,
          slot_capacity: kitchen.slot_capacity ?? 0,
        })
        .select()
        .single();
      if (error) return json({ error: error.message }, 500);
      return json({ product }, 201);
    }

    if (action === 'update') {
      if (!p.id) return json({ error: 'id produit requis' }, 400);
      const { data: current, error: currentErr } = await admin
        .from('products')
        .select('category, shelf_category, promo_percent, sold_by')
        .eq('id', p.id)
        .eq('shop_id', ctx.shopId)
        .maybeSingle();
      if (currentErr) return json({ error: currentErr.message }, 500);
      if (!current) return json({ error: 'Produit introuvable' }, 404);
      const update = {};
      for (const f of ['name', 'description', 'image_url', 'toporder_product_id']) {
        if (p[f] !== undefined) update[f] = p[f];
      }
      if (p.category !== undefined || p.promo_percent !== undefined) {
        Object.assign(update, applyPromo(current, p));
      }
      if (p.price_cents !== undefined) update.price_cents = Math.round(Number(p.price_cents));
      if (p.vat_rate !== undefined) update.vat_rate = Number(p.vat_rate);
      if (p.available !== undefined) update.available = p.available !== false;
      if (p.sold_by !== undefined) update.sold_by = p.sold_by === 'weight' ? 'weight' : 'piece';
      const nextSold = update.sold_by || current.sold_by || 'piece';
      if (p.pay_mode !== undefined || p.sold_by !== undefined) update.pay_mode = payMode(nextSold, p.pay_mode);
      const stock = cleanStock(nextSold, p);
      if (stock?.error) return json({ error: stock.error }, 400);
      if (stock) Object.assign(update, stock);
      const kitchen = cleanKitchen(p);
      if (kitchen?.error) return json({ error: kitchen.error }, 400);
      Object.assign(update, kitchen);
      if (p.allergens !== undefined) {
        const allergens = cleanAllergens(p.allergens);
        if (!allergens) return json({ error: 'Indiquez les allergènes, ou cochez « Aucun allergène ».' }, 400);
        update.allergens = allergens;
      }
      if (p.label !== undefined) {
        const label = cleanLabel(p.label);
        if (label?.error) return json({ error: label.error }, 400);
        update.label = label;
      }

      const { data: product, error } = await admin
        .from('products')
        .update(update)
        .eq('id', p.id)
        .eq('shop_id', ctx.shopId)
        .select()
        .single();
      if (error) return json({ error: error.message }, 500);
      return json({ product });
    }

    if (action === 'import') {
      const incoming = Array.isArray(body.products) ? body.products.slice(0, 2000) : [];
      const { data: existing, error: listErr } = await admin
        .from('products')
        .select('id, name, category, shelf_category, promo_percent')
        .eq('shop_id', ctx.shopId);
      if (listErr) return json({ error: listErr.message }, 500);
      const byName = new Map((existing || []).map((item) => [String(item.name || '').trim().toLocaleLowerCase('fr-FR'), item]));
      let created = 0;
      let updated = 0;
      let skipped = 0;
      const toInsert = [];
      for (const row of incoming) {
        const name = String(row?.name || '').trim().slice(0, 120);
        const price = euroCents(row?.price);
        if (!name || price == null) {
          skipped += 1;
          continue;
        }
        const category = String(row?.category || '').trim().slice(0, 80);
        const key = name.toLocaleLowerCase('fr-FR');
        const current = byName.get(key);
        if (current && !current.id) {
          current.price_cents = price;
          if (category) {
            const promo = applyPromo(current, { category, promo_percent: 0 });
            current.category = promo.category;
            current.shelf_category = promo.shelf_category;
          }
          continue;
        }
        if (current) {
          const update = { price_cents: price };
          if (category) Object.assign(update, applyPromo(current, { category }));
          const { error } = await admin
            .from('products')
            .update(update)
            .eq('id', current.id)
            .eq('shop_id', ctx.shopId);
          if (error) return json({ error: error.message }, 500);
          updated += 1;
        } else {
          const promo = applyPromo(null, { category, promo_percent: 0 });
          const fresh = {
            shop_id: ctx.shopId,
            name,
            description: '',
            price_cents: price,
            vat_rate: 0.055,
            image_url: '',
            category: promo.category,
            shelf_category: promo.shelf_category,
            promo_percent: 0,
            sold_by: 'piece',
            pay_mode: 'card',
            allergens: null,
            available: true,
            stock_tracked: false,
            stock_qty: 0,
          };
          toInsert.push(fresh);
          byName.set(key, fresh);
        }
      }
      if (toInsert.length) {
        const { error } = await admin.from('products').insert(toInsert);
        if (error) return json({ error: error.message }, 500);
        created = toInsert.length;
      }
      return json({ created, updated, skipped });
    }

    if (action === 'delete') {
      if (!p.id) return json({ error: 'id produit requis' }, 400);
      const { error } = await admin.from('products').delete().eq('id', p.id).eq('shop_id', ctx.shopId);
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true });
    }

    return json({ error: 'Action inconnue' }, 400);
  } catch (err) {
    console.error('admin-products:', err);
    return json({ error: err.message || 'Erreur interne' }, 500);
  }
});