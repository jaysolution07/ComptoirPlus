// Déploie les Edge Functions via la Management API (pas besoin de CLI ni Docker).
// Usage : node deploy-functions.mjs
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const token = process.env.SUPABASE_ADMIN_TOKEN;
const ref = process.env.SUPABASE_PROJECT_REF || 'rkhlbnwuhapbtbgdiqcy';
if (!token) {
  console.error('❌ Variable SUPABASE_ADMIN_TOKEN manquante');
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase', 'functions');
const functions = ['get-order', 'create-order', 'confirm-order', 'cancel-order', 'create-admin', 'create-merchant', 'admin-shop', 'admin-products', 'admin-orders', 'admin-customers', 'register-customer', 'admin-messages', 'admin-payments', 'stripe-webhook', 'platform-admin'];

for (const slug of functions) {
  const file = join(root, slug, 'index.ts');
  const source = readFileSync(file, 'utf8');

  const form = new FormData();
  form.append(
    'metadata',
    new Blob([JSON.stringify({ entrypoint_path: 'index.ts', name: slug, verify_jwt: false })], {
      type: 'application/json',
    })
  );
  form.append('file', new Blob([source], { type: 'application/typescript' }), 'index.ts');

  console.log(`→ Déploiement de "${slug}"…`);
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/functions/deploy?slug=${slug}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const text = await res.text();
  console.log(`  HTTP ${res.status}`);
  if (text) {
    try {
      console.log('  ' + JSON.stringify(JSON.parse(text)).slice(0, 500));
    } catch {
      console.log('  ' + text.slice(0, 500));
    }
  }
  if (!res.ok) process.exitCode = 1;
}

if (!process.exitCode) console.log('\n✅ Fonctions déployées !');
