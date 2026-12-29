// Exécute un fichier SQL sur le projet Supabase via la Management API.
// Usage : node run-sql.mjs <fichier.sql>
import { readFileSync } from 'node:fs';

const token = process.env.SUPABASE_ADMIN_TOKEN;
const ref = process.env.SUPABASE_PROJECT_REF || 'rkhlbnwuhapbtbgdiqcy';
const file = process.argv[2];
if (!token) {
  console.error('❌ Variable SUPABASE_ADMIN_TOKEN manquante');
  process.exit(1);
}
if (!file) {
  console.error('❌ Usage : node run-sql.mjs <fichier.sql>');
  process.exit(1);
}

const query = readFileSync(file, 'utf8');
const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ query }),
});

const text = await res.text();
console.log(`HTTP ${res.status}`);
if (text) {
  try {
    const json = JSON.parse(text);
    console.log(JSON.stringify(json, null, 2).slice(0, 3000));
  } catch {
    console.log(text.slice(0, 3000));
  }
}
if (!res.ok) process.exit(1);
