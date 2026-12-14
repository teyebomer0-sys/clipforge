'use strict';
// Groq model listesi - vision destekli modeli bul
const fs = require('fs');
const path = require('path');
try {
  const envTxt = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8');
  for (const line of envTxt.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch (_) {}

(async () => {
  const r = await fetch('https://api.groq.com/openai/v1/models', {
    headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json();
  const ids = (j.data || []).map((d) => d.id).sort();
  console.log(`HTTP ${r.status} | model sayisi: ${ids.length}`);
  for (const id of ids) console.log('  ' + id);
  process.exit(0);
})();
