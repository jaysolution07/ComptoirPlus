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

async function importRows(shopId, rows) {
  const { data: existing, error } = await admin
    .from('customers')
    .select('id, first_name, last_name, email, phone, newsletter_opt_in, sms_opt_in')
    .eq('shop_id', shopId);
  if (error) throw new Error(error.message);

  const byEmail = new Map();
  const byPhone = new Map();
  for (const customer of existing || []) {
    if (customer.email) byEmail.set(customer.email, customer);
    if (customer.phone) byPhone.set(customer.phone, customer);
  }

  const pending = [];
  const updates = [];
  let created = 0;
  let merged = 0;
  let skipped = 0;
  let conflicts = 0;

  for (const raw of rows || []) {
    const email = normEmail(raw.email);
    const phone = normPhone(raw.phone);
    const firstName = cleanName(raw.first_name);
    const lastName = cleanName(raw.last_name);
    const wantsNewsletter = raw.newsletter === true;
    const wantsSms = raw.sms === true;
    if (!email && !phone) {
      skipped += 1;
      continue;
    }

    const waiting = pending.filter((row) => (email && row.email === email) || (phone && row.phone === phone));
    if (waiting.length > 1) {
      conflicts += 1;
      continue;
    }
    if (waiting.length === 1) {
      const row = waiting[0];
      if (email && row.email && row.email !== email && phone && row.phone === phone) {
        conflicts += 1;
        continue;
      }
      if (!row.email && email) row.email = email;
      if (!row.phone && phone) row.phone = phone;
      if (!row.first_name && firstName) row.first_name = firstName;
      if (!row.last_name && lastName) row.last_name = lastName;
      if (wantsNewsletter) row.newsletter_opt_in = true;
      if (wantsSms) row.sms_opt_in = true;
      merged += 1;
      continue;
    }

    const byMail = email ? byEmail.get(email) : null;
    const byTel = phone ? byPhone.get(phone) : null;
    if (byMail && byTel && byMail.id !== byTel.id) {
      conflicts += 1;
      continue;
    }
    const found = byMail || byTel;
    if (found) {
      const patch = { id: found.id };
      let changed = false;
      if (!found.email && email) { found.email = email; patch.email = email; changed = true; }
      if (!found.phone && phone) { found.phone = phone; patch.phone = phone; changed = true; }
      if (!found.first_name && firstName) { found.first_name = firstName; patch.first_name = firstName; changed = true; }
      if (!found.last_name && lastName) { found.last_name = lastName; patch.last_name = lastName; changed = true; }
      if (wantsNewsletter && found.newsletter_opt_in !== true) {
        found.newsletter_opt_in = true;
        patch.newsletter_opt_in = true;
        changed = true;
      }
      if (wantsSms && found.sms_opt_in !== true) {
        found.sms_opt_in = true;
        patch.sms_opt_in = true;
        changed = true;
      }
      if (email) byEmail.set(email, found);
      if (phone) byPhone.set(phone, found);
      if (changed) updates.push(patch);
      merged += 1;
      continue;
    }

    pending.push({
      shop_id: shopId,
      first_name: firstName,
      last_name: lastName,
      email,
      phone,
      newsletter_opt_in: wantsNewsletter,
      sms_opt_in: wantsSms,
    });
    created += 1;
  }

  if (pending.length) {
    const { error: insertError } = await admin.from('customers').insert(pending);
    if (insertError) throw new Error(insertError.message);
  }

  for (const patch of updates) {
    const { id, ...fields } = patch;
    const { error: updateError } = await admin.from('customers').update(fields).eq('id', id).eq('shop_id', shopId);
    if (updateError) throw new Error(updateError.message);
  }

  return { created, merged, skipped, conflicts };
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
    const customer = body.customer || {};

    if (action === 'list') {
      const { data, error } = await admin
        .from('customers')
        .select('id, first_name, last_name, email, phone, newsletter_opt_in, sms_opt_in, created_at')
        .eq('shop_id', ctx.shopId)
        .order('last_name')
        .order('first_name');
      if (error) return json({ error: error.message }, 500);
      return json({ customers: data || [] });
    }

    if (action === 'save') {
      const email = normEmail(customer.email);
      const phone = normPhone(customer.phone);
      if (!email && !phone && !cleanName(customer.first_name) && !cleanName(customer.last_name)) {
        return json({ error: 'Indique un nom, un e-mail ou un téléphone' }, 400);
      }
      const row = {
        first_name: cleanName(customer.first_name),
        last_name: cleanName(customer.last_name),
        email,
        phone,
        newsletter_opt_in: customer.newsletter === true,
        sms_opt_in: customer.sms === true,
      };

      let query = admin.from('customers').select('id, email, phone').eq('shop_id', ctx.shopId);
      const { data: existing, error: existingError } = await query;
      if (existingError) return json({ error: existingError.message }, 500);
      const clash = (existing || []).find((item) =>
        item.id !== customer.id && ((email && item.email === email) || (phone && item.phone === phone))
      );
      if (clash) return json({ error: 'Ce client existe déjà (même e-mail ou même téléphone).' }, 409);

      if (customer.id) {
        const { data, error } = await admin
          .from('customers')
          .update(row)
          .eq('id', customer.id)
          .eq('shop_id', ctx.shopId)
          .select('id, first_name, last_name, email, phone, newsletter_opt_in, sms_opt_in, created_at')
          .single();
        if (error) return json({ error: error.message }, 500);
        return json({ customer: data });
      }

      const { data, error } = await admin
        .from('customers')
        .insert({ ...row, shop_id: ctx.shopId })
        .select('id, first_name, last_name, email, phone, newsletter_opt_in, sms_opt_in, created_at')
        .single();
      if (error) return json({ error: error.message }, 500);
      return json({ customer: data }, 201);
    }

    if (action === 'delete') {
      if (!customer.id) return json({ error: 'Client introuvable' }, 400);
      const { error } = await admin.from('customers').delete().eq('id', customer.id).eq('shop_id', ctx.shopId);
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true });
    }

    if (action === 'import') {
      const rows = Array.isArray(body.customers) ? body.customers.slice(0, 2000) : [];
      const result = await importRows(ctx.shopId, rows);
      return json(result);
    }

    return json({ error: 'Action inconnue' }, 400);
  } catch (err) {
    console.error('admin-customers:', err);
    return json({ error: err.message || 'Erreur interne' }, 500);
  }
});
