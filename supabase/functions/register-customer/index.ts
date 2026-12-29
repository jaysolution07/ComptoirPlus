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

function normEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

function normPhone(value) {
  let digits = String(value || '').replace(/[^\d+]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  if (digits.startsWith('0033')) digits = `0${digits.slice(4)}`;
  else if (digits.startsWith('33') && digits.length >= 11) digits = `0${digits.slice(2)}`;
  if (digits.length === 9 && /^[1-9]/.test(digits)) digits = `0${digits}`;
  if (/^0\d{9}$/.test(digits)) return digits;
  if (/^\d{8,15}$/.test(digits)) return digits;
  return '';
}

function cleanName(value) {
  return String(value || '').trim().slice(0, 80);
}

function profileOf(row, fallbackEmail) {
  return {
    saved: Boolean(row),
    newsletter: Boolean(row?.newsletter_opt_in),
    firstName: row?.first_name || '',
    lastName: row?.last_name || '',
    phone: row?.phone || '',
    email: row?.email || fallbackEmail || '',
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const authHeader = req.headers.get('Authorization') || '';
  const { data, error } = await anonClient.auth.getUser(authHeader.replace('Bearer ', ''));
  if (error || !data.user) return json({ error: 'Connexion requise' }, 401);

  try {
    const body = await req.json().catch(() => ({}));
    const email = normEmail(data.user.email);
    if (!email) return json({ error: 'E-mail du compte introuvable' }, 400);

    const slug = String(body.slug || '').trim();
    const { data: shop, error: shopError } = await admin
      .from('shops')
      .select('id')
      .eq('slug', slug)
      .eq('is_active', true)
      .maybeSingle();
    if (shopError) return json({ error: shopError.message }, 500);
    if (!shop) return json({ error: 'Boutique introuvable' }, 404);

    const columns = 'id, newsletter_opt_in, user_id, first_name, last_name, phone, email';
    const { data: byUser, error: byUserError } = await admin
      .from('customers')
      .select(columns)
      .eq('shop_id', shop.id)
      .eq('user_id', data.user.id)
      .maybeSingle();
    if (byUserError) return json({ error: byUserError.message }, 500);

    const { data: byEmail, error: byEmailError } = await admin
      .from('customers')
      .select(columns)
      .eq('shop_id', shop.id)
      .eq('email', email)
      .maybeSingle();
    if (byEmailError) return json({ error: byEmailError.message }, 500);

    const current = byUser || byEmail;
    if ((body.action || 'status') !== 'save') return json(profileOf(current, email));

    if (current?.user_id && current.user_id !== data.user.id) {
      return json({ error: 'Cette adresse est déjà liée à un autre compte' }, 409);
    }

    const newsletter = body.newsletter === true;
    const patch = {
      user_id: data.user.id,
      newsletter_opt_in: newsletter,
    };
    if (body.firstName !== undefined) patch.first_name = cleanName(body.firstName);
    if (body.lastName !== undefined) patch.last_name = cleanName(body.lastName);
    if (body.phone !== undefined) {
      const phone = normPhone(body.phone);
      if (String(body.phone || '').trim() && !phone) {
        return json({ error: 'Ce numéro de téléphone n’est pas valide.' }, 400);
      }
      patch.phone = phone;
    }
    if (body.email !== undefined) {
      const nextEmail = normEmail(body.email);
      if (!nextEmail) return json({ error: 'Indiquez un e-mail valide.' }, 400);
      patch.email = nextEmail;
    } else if (!current) {
      patch.email = email;
    }

    async function taken(column, value) {
      if (!value) return false;
      const { data: other, error: otherError } = await admin
        .from('customers')
        .select('id, user_id')
        .eq('shop_id', shop.id)
        .eq(column, value)
        .maybeSingle();
      if (otherError) throw new Error(otherError.message);
      if (!other) return false;
      if (current && other.id === current.id) return false;
      if (other.user_id === data.user.id) return false;
      return true;
    }
    if (await taken('email', patch.email)) {
      return json({ error: 'Cet e-mail est déjà dans le carnet de la boutique.' }, 409);
    }
    if (await taken('phone', patch.phone)) {
      return json({ error: 'Ce numéro est déjà dans le carnet de la boutique.' }, 409);
    }

    if (!current) {
      const { data: created, error: insertError } = await admin.from('customers').insert({
        shop_id: shop.id,
        email,
        first_name: '',
        last_name: '',
        phone: '',
        ...patch,
      }).select(columns).single();
      if (insertError) return json({ error: insertError.message }, 500);
      return json(profileOf(created, email));
    }

    const { data: updated, error: updateError } = await admin
      .from('customers')
      .update(patch)
      .eq('id', current.id)
      .eq('shop_id', shop.id)
      .select(columns)
      .single();
    if (updateError) return json({ error: updateError.message }, 500);
    return json(profileOf(updated, email));
  } catch (err) {
    console.error('register-customer:', err);
    return json({ error: err.message || 'Erreur interne' }, 500);
  }
});
