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

function brevoMobile(value) {
  let digits = String(value || '').replace(/[^\d+]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  if (digits.startsWith('0033')) digits = `0${digits.slice(4)}`;
  else if (digits.startsWith('33') && digits.length >= 11) digits = `0${digits.slice(2)}`;
  if (/^0[67]\d{8}$/.test(digits)) return `33${digits.slice(1)}`;
  return '';
}

function clean(value, max) {
  return String(value || '').trim().slice(0, max);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function publicSettings(row) {
  const key = row?.brevo_api_key || '';
  return {
    connected: Boolean(key),
    accountEmail: row?.brevo_account_email || '',
    senderName: row?.sender_name || '',
    senderEmail: row?.sender_email || '',
    smsSender: row?.sms_sender || '',
    keyHint: key ? key.slice(-4) : '',
  };
}

async function loadSettings(shopId) {
  const { data, error } = await admin
    .from('shop_messaging')
    .select('brevo_api_key, brevo_account_email, sender_name, sender_email, sms_sender')
    .eq('shop_id', shopId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

async function brevo(apiKey, path, options: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`https://api.brevo.com/v3${path}`, {
    method: options.method || 'GET',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': apiKey,
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = { message: text.slice(0, 300) };
  }
  if (!res.ok) {
    const message = payload?.message || payload?.error || `Brevo a répondu ${res.status}`;
    throw new Error(typeof message === 'string' ? message : 'Brevo a refusé la demande');
  }
  return payload;
}

async function loadAudience(shopId) {
  const { data, error } = await admin
    .from('customers')
    .select('id, first_name, last_name, email, phone, newsletter_opt_in, sms_opt_in')
    .eq('shop_id', shopId)
    .order('last_name')
    .order('first_name');
  if (error) throw new Error(error.message);
  const audience = [];
  for (const row of data || []) {
    const email = row.newsletter_opt_in ? normEmail(row.email) : '';
    const mobile = row.sms_opt_in ? brevoMobile(row.phone) : '';
    if (!email && !mobile) continue;
    audience.push({
      id: row.id,
      name: `${row.first_name || ''} ${row.last_name || ''}`.trim(),
      email,
      phone: mobile ? `0${mobile.slice(2)}` : '',
    });
  }
  return audience;
}

function audienceSummary(audience) {
  return {
    audience,
    emailRecipients: audience.filter((person) => person.email).length,
    smsRecipients: audience.filter((person) => person.phone).length,
  };
}

function selectedRecipients(audience, channel, ids) {
  const wanted = new Set((Array.isArray(ids) ? ids : []).map((id) => String(id)).slice(0, 2000));
  return audience.filter((person) => wanted.has(person.id) && (channel === 'email' ? person.email : person.phone));
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const ctx = await requireAdmin(req);
  if (!ctx) return json({ error: 'Non autorisé (compte admin requis)' }, 401);
  const { data: billed } = await admin.from('shops').select('billing').eq('id', ctx.shopId).maybeSingle();
  if (billed?.billing?.status === 'cancelled') return json({ error: 'Abonnement arrêté. La boutique est fermée.' }, 403);

  try {
    const body = await req.json().catch(() => ({}));
    const action = body.action || 'status';
    const current = await loadSettings(ctx.shopId);

    if (action === 'status') {
      const audience = await loadAudience(ctx.shopId);
      return json({ ...publicSettings(current), ...audienceSummary(audience) });
    }

    if (action === 'save') {
      const apiKey = clean(body.apiKey, 200) || current?.brevo_api_key || '';
      const senderEmail = normEmail(body.senderEmail);
      const senderName = clean(body.senderName, 70);
      const smsSender = clean(body.smsSender, 11).replace(/\s+/g, '');
      if (!apiKey) return json({ error: 'Colle la clé API de ton compte Brevo.' }, 400);
      if (body.senderEmail && !senderEmail) return json({ error: 'L’adresse d’expéditeur n’est pas valide.' }, 400);
      if (smsSender && !/^[A-Za-z0-9]{3,11}$/.test(smsSender)) {
        return json({ error: 'Le nom d’expéditeur SMS doit faire 3 à 11 lettres ou chiffres, sans espace.' }, 400);
      }

      const account = await brevo(apiKey, '/account');
      const row = {
        shop_id: ctx.shopId,
        brevo_api_key: apiKey,
        brevo_account_email: normEmail(account?.email),
        sender_name: senderName,
        sender_email: senderEmail,
        sms_sender: smsSender,
        updated_at: new Date().toISOString(),
      };
      const { error } = await admin.from('shop_messaging').upsert(row, { onConflict: 'shop_id' });
      if (error) return json({ error: error.message }, 500);
      const audience = await loadAudience(ctx.shopId);
      return json({ ...publicSettings(row), ...audienceSummary(audience) });
    }

    if (action === 'send-email' || action === 'send-sms') {
      if (!current?.brevo_api_key) {
        return json({ error: 'Relie d’abord ton compte Brevo.' }, 400);
      }
      const offset = Math.max(0, Math.floor(Number(body.offset) || 0));
      const channel = action === 'send-email' ? 'email' : 'sms';
      const people = selectedRecipients(await loadAudience(ctx.shopId), channel, body.ids);
      if (!people.length) {
        return json({ error: 'Choisis au moins un destinataire qui a accepté ce type de message.' }, 400);
      }

      if (channel === 'email') {
        const subject = clean(body.subject, 140).replace(/\s+/g, ' ');
        const text = clean(body.text, 5000);
        if (!subject || !text) return json({ error: 'Indique un sujet et un message.' }, 400);
        if (!normEmail(current.sender_email) || !clean(current.sender_name, 70)) {
          return json({ error: 'Indique le nom et l’adresse d’expéditeur, déjà validés dans Brevo.' }, 400);
        }
        const batch = people.slice(offset, offset + 50);
        if (!batch.length) return json({ sent: 0, nextOffset: people.length, total: people.length, done: true });
        await brevo(current.brevo_api_key, '/smtp/email', {
          method: 'POST',
          body: {
            sender: { name: current.sender_name, email: current.sender_email },
            subject,
            textContent: text,
            htmlContent: `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`,
            messageVersions: batch.map((person) => ({
              to: [{
                email: person.email,
                name: person.name || undefined,
              }],
            })),
          },
        });
        const nextOffset = offset + batch.length;
        return json({ sent: batch.length, nextOffset, total: people.length, done: nextOffset >= people.length });
      }

      const text = clean(body.text, 480);
      if (!text) return json({ error: 'Écris le SMS.' }, 400);
      if (!/^[A-Za-z0-9]{3,11}$/.test(current.sms_sender || '')) {
        return json({ error: 'Indique un nom d’expéditeur SMS validé dans Brevo (3 à 11 lettres ou chiffres).' }, 400);
      }
      const batch = people.slice(offset, offset + 20);
      if (!batch.length) return json({ sent: 0, nextOffset: people.length, total: people.length, done: true });
      let sentInBatch = 0;
      for (const person of batch) {
        try {
          await brevo(current.brevo_api_key, '/transactionalSMS/sms', {
            method: 'POST',
            body: {
              sender: current.sms_sender,
              recipient: `33${person.phone.slice(1)}`,
              content: text,
              type: 'marketing',
              unicodeEnabled: true,
            },
          });
          sentInBatch += 1;
        } catch (err) {
          const already = sentInBatch ? ` ${sentInBatch} SMS de ce lot sont déjà partis.` : '';
          throw new Error(`${err.message || 'Envoi SMS refusé.'}${already}`);
        }
      }
      const nextOffset = offset + batch.length;
      return json({ sent: batch.length, nextOffset, total: people.length, done: nextOffset >= people.length });
    }

    return json({ error: 'Action inconnue' }, 400);
  } catch (err) {
    console.error('admin-messages:', err?.message || err);
    return json({ error: err.message || 'Erreur interne' }, 500);
  }
});
