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

/** Vérifie que l'appelant est un admin et retourne { user, profile, shop } */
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

  const { data: shop } = await admin
    .from('shops')
    .select('*')
    .eq('id', profile.shop_id)
    .single();
  if (!shop) return null;

  return { user: data.user, profile, shop };
}

// Champs modifiables depuis le portail admin
const SHOP_FIELDS = [
  'name', 'description', 'address', 'phone', 'email', 'logo_url',
  'banner_url', 'background_color', 'accent_color', 'about', 'is_active',
];
const TOPORDER_FIELDS = ['shopId', 'shopGroupId', 'apiKey', 'baseUrl', 'source'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toporderBase(shop, override) {
  const raw = override || shop?.toporder?.baseUrl || 'https://publicproxy.demo.toporder.fr';
  return String(raw).replace(/\/$/, '');
}

async function toporderGet(baseUrl, path, apiKey) {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { Authorization: apiKey, Accept: 'application/json' },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.message || data.title || data.error || JSON.stringify(data);
    throw new Error(`Toporder ${res.status}: ${msg}`);
  }
  return data;
}

function simplifyCatalog(products) {
  return (Array.isArray(products) ? products : [])
    .filter((p) => p && !p.isHidden && !p.isUndefined)
    .map((p) => ({
      id: p.id,
      name: p.name || '',
      codeArticle: p.codeArticle || '',
      reference: p.refProduct || '',
    }))
    .filter((p) => p.codeArticle || p.name);
}

function cleanHex(value) {
  const text = String(value || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(text) ? text.toLowerCase() : '';
}

function cleanAppearance(value) {
  const source = value && typeof value === 'object' ? value : {};
  const layouts = { maison: 'maison', journal: 'journal', bandes: 'bandes', editorial: 'maison', market: 'journal', menu: 'bandes' };
  const layout = layouts[source.layout] || 'maison';
  const typeface = ['terroir', 'contemporain', 'atelier'].includes(source.typeface) ? source.typeface : 'terroir';
  return {
    layout,
    typeface,
    tagline: String(source.tagline || '').trim().slice(0, 80),
    tabNote: String(source.tabNote || '').trim().slice(0, 60),
    buttons: source.buttons === 'square' ? 'square' : 'round',
    photos: source.photos === 'bleed' ? 'bleed' : 'framed',
    paper: source.paper === 'grain' ? 'grain' : 'plain',
    trades: cleanTrades(source.trades),
    tradeDisplay: source.tradeDisplay === 'solo' ? 'solo' : 'cards',
    orderTitle: String(source.orderTitle || '').trim().slice(0, 80),
    orderText: String(source.orderText || '').trim().slice(0, 280),
  };
}

function cleanTrades(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 12).map((item) => {
    const name = String(item?.name || '').trim().slice(0, 40);
    const photo = String(item?.photo || '');
    const safePhoto = photo.startsWith('data:image/') && photo.length < 900000 ? photo : '';
    return name ? { name, photo: safePhoto } : null;
  }).filter(Boolean);
}
const LEGAL_FIELDS = ['companyName', 'legalForm', 'siret', 'vatNumber', 'capital', 'director', 'mediator', 'address'];

function cleanLegal(value) {
  const source = value && typeof value === 'object' ? value : {};
  const legal = {};
  for (const field of LEGAL_FIELDS) legal[field] = String(source[field] || '').trim().slice(0, 180);
  legal.siret = legal.siret.replace(/\D/g, '').slice(0, 14);
  return legal;
}
const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const SLOT_RE = /^([01]\d|2[0-3]):(00|30)$/;

function slotMinutes(slot) {
  const [hour, minute] = String(slot).split(':').map(Number);
  return hour * 60 + minute;
}

function cleanRange(range) {
  if (!Array.isArray(range)) return ['', ''];
  const start = SLOT_RE.test(String(range[0] || '')) ? String(range[0]) : '';
  const end = SLOT_RE.test(String(range[1] || '')) ? String(range[1]) : '';
  if (!start || !end || slotMinutes(end) < slotMinutes(start)) return ['', ''];
  return [start, end];
}

function slotsInRange(start, end) {
  if (!start || !end) return [];
  const slots = [];
  for (let minutes = slotMinutes(start); minutes <= slotMinutes(end); minutes += 30) {
    slots.push(`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`);
  }
  return slots;
}

function cleanWeek(week) {
  const out = {};
  for (const key of DAY_KEYS) {
    const day = week?.[key] || {};
    const ranges = [cleanRange(day.ranges?.[0]), cleanRange(day.ranges?.[1])];
    out[key] = { open: Boolean(day.open) && ranges.some((range) => range[0]), ranges };
  }
  return out;
}
const PICKUP_FIELDS = ['enabled', 'slots', 'leadTimeMinutes'];
const PAYMENT_FIELDS = ['online', 'currency'];

function slugify(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

async function slugForName(name, shopId, currentSlug) {
  const base = slugify(name) || 'boutique';
  for (let i = 0; i < 20; i++) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`;
    if (candidate === currentSlug) return currentSlug;
    const { data, error } = await admin.from('shops').select('id').eq('slug', candidate).maybeSingle();
    if (error) throw new Error(error.message);
    if (!data || data.id === shopId) return candidate;
  }
  throw new Error('Impossible de créer un lien public pour ce nom');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const ctx = await requireAdmin(req);
  if (!ctx) return json({ error: 'Non autorisé (compte admin requis)' }, 401);

  try {
    const body = await req.json().catch(() => ({}));
    const action = body.action || 'get';

    if (action === 'get') {
      return json({ shop: ctx.shop });
    }
    if (ctx.shop?.billing?.status === 'cancelled') {
      return json({ error: 'Abonnement arrêté. La boutique est fermée.' }, 403);
    }

    if (action === 'update') {
      const s = body.shop || {};
      const update = {};

      // Champs simples
      for (const f of SHOP_FIELDS) {
        if (s[f] !== undefined) update[f] = s[f];
      }
      if (update.accent_color !== undefined) {
        const accent = cleanHex(update.accent_color);
        if (accent) update.accent_color = accent;
        else delete update.accent_color;
      }
      if (update.background_color !== undefined) {
        const background = cleanHex(update.background_color);
        if (background) update.background_color = background;
        else delete update.background_color;
      }
      if (s.appearance && typeof s.appearance === 'object') update.appearance = cleanAppearance(s.appearance);

      // Config Toporder (secrets compris) — fusion partielle
      if (s.toporder && typeof s.toporder === 'object') {
        const merged = { ...(ctx.shop.toporder || {}), ...s.toporder };
        for (const f of TOPORDER_FIELDS) {
          if (merged[f] !== undefined) update.toporder = { ...(update.toporder || {}), [f]: merged[f] };
        }
      }

      // Créneaux de retrait
      if (s.pickup && typeof s.pickup === 'object') {
        const merged = { ...(ctx.shop.pickup || {}), ...s.pickup };
        const pickup = {};
        for (const f of PICKUP_FIELDS) if (merged[f] !== undefined) pickup[f] = merged[f];
        if (merged.week && typeof merged.week === 'object') {
          pickup.week = cleanWeek(merged.week);
          const union = [];
          for (const key of DAY_KEYS) {
            if (!pickup.week[key].open) continue;
            for (const range of pickup.week[key].ranges) union.push(...slotsInRange(range[0], range[1]));
          }
          pickup.slots = [...new Set(union)].sort();
        } else if (Array.isArray(pickup.slots)) {
          pickup.slots = [...new Set(pickup.slots.map((slot) => String(slot).trim()).filter((slot) => SLOT_RE.test(slot)))].sort();
        }
        if (pickup.leadTimeMinutes !== undefined) {
          pickup.leadTimeMinutes = Math.max(0, Math.round(Number(pickup.leadTimeMinutes) || 0));
        }
        const cap = Math.round(Number(merged.maxPerSlot));
        pickup.maxPerSlot = Number.isFinite(cap) && cap > 0 ? Math.min(500, cap) : 0;
        const step = Math.round(Number(merged.slotStepMinutes));
        pickup.slotStepMinutes = [5, 10, 15, 20, 30].includes(step) ? step : 10;
        update.pickup = pickup;
      }

      if (s.legal && typeof s.legal === 'object') {
        update.legal = cleanLegal({ ...(ctx.shop.legal || {}), ...s.legal });
      }

      // Paiement
      if (s.payment && typeof s.payment === 'object') {
        const merged = { ...(ctx.shop.payment || {}), ...s.payment };
        const payment = {};
        for (const f of PAYMENT_FIELDS) if (merged[f] !== undefined) payment[f] = merged[f];
        if (typeof ctx.shop.payment?.cardReady === 'boolean') payment.cardReady = ctx.shop.payment.cardReady;
        update.payment = payment;
      }

      const nextName = String(s.name ?? ctx.shop.name ?? '').trim();
      if (nextName) update.slug = await slugForName(nextName, ctx.shop.id, ctx.shop.slug);

      if (Object.keys(update).length === 0) return json({ error: 'Aucun champ à mettre à jour' }, 400);

      const { data: shop, error } = await admin
        .from('shops')
        .update(update)
        .eq('id', ctx.shop.id)
        .select()
        .single();
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true, shop });
    }

    if (action === 'link-toporder') {
      const apiKey = String(body.apiKey || ctx.shop.toporder?.apiKey || '').trim();
      const baseUrl = toporderBase(ctx.shop, body.baseUrl);
      if (!apiKey) return json({ error: 'Clé API Toporder requise' }, 400);

      const context = await toporderGet(baseUrl, '/ppe/context', apiKey);
      const shopId = context.shopId;
      const shopGroupId = context.shopGroupId;
      if (!UUID_RE.test(String(shopId || ''))) {
        return json({ error: 'Réponse /ppe/context sans shopId UUID' }, 502);
      }

      const toporder = {
        ...(ctx.shop.toporder || {}),
        apiKey,
        baseUrl,
        shopId,
        shopGroupId: shopGroupId || '',
        source: ctx.shop.toporder?.source || 'ComptoirPlus',
      };
      const { data: shop, error } = await admin
        .from('shops')
        .update({ toporder })
        .eq('id', ctx.shop.id)
        .select()
        .single();
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true, shop, shopId, shopGroupId });
    }

    if (action === 'catalog') {
      const t = ctx.shop.toporder || {};
      const apiKey = String(t.apiKey || '').trim();
      if (!apiKey) return json({ error: 'Reliez d’abord la caisse (clé API)' }, 400);
      const baseUrl = toporderBase(ctx.shop);
      let shopGroupId = t.shopGroupId;
      if (!UUID_RE.test(String(shopGroupId || ''))) {
        const context = await toporderGet(baseUrl, '/ppe/context', apiKey);
        shopGroupId = context.shopGroupId;
      }
      if (!UUID_RE.test(String(shopGroupId || ''))) {
        return json({ error: 'shopGroupId introuvable via /ppe/context' }, 502);
      }
      const products = await toporderGet(
        baseUrl,
        `/ppe/product/shopgroup/${shopGroupId}?PaginationFrom=0&PaginationTo=100`,
        apiKey
      );
      return json({ ok: true, products: simplifyCatalog(products) });
    }

    return json({ error: 'Action inconnue' }, 400);
  } catch (err) {
    console.error('admin-shop:', err);
    return json({ error: err.message || 'Erreur interne' }, 500);
  }
});