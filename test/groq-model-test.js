'use strict';
// Groq model testi: hangi model + response_format kombinasyonu calisiyor?
const fs = require('fs');
const path = require('path');
const env = Object.fromEntries(
  fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8')
    .split(/\r?\n/).filter((l) => l.includes('=') && !l.startsWith('#'))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).trim()]; })
);

async function test(model, useRF) {
  const body = {
    model,
    messages: [
      { role: 'system', content: 'SADECE tek satir JSON don: {"score":0-100,"reason":"<=80 karakter"}.' },
      { role: 'user', content: 'Kanal: #test, z=18, 38 mesaj/10s, 38 konusmaci, emote 2.95 - sohbet patlamasi!' },
    ],
    temperature: 0.3,
    max_tokens: 120,
  };
  if (useRF) body.response_format = { type: 'json_object' };
  const tag = model + (useRF ? ' +RF' : '      ');
  try {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.GROQ_API_KEY}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    const j = await r.json();
    if (!r.ok) { console.log(`${tag} -> HTTP ${r.status} ${String(j.error && j.error.message).slice(0, 100)}`); return; }
    const txt = String(j.choices[0].message.content);
    console.log(`${tag} -> OK: ${txt.slice(0, 160)}`);
    // JSON parse denemesi
    try { JSON.parse(txt); console.log(`${tag} -> JSON PARSE: GECTI`); }
    catch (e) {
      const m = txt.match(/\{[\s\S]*\}/);
      if (m) { try { JSON.parse(m[0]); console.log(`${tag} -> JSON PARSE (regex kurtarma): GECTI`); } catch (_) { console.log(`${tag} -> JSON PARSE: BASARISIZ`); } }
      else console.log(`${tag} -> JSON PARSE: BASARISIZ (parantez yok)`);
    }
  } catch (e) { console.log(`${tag} -> HATA ${e.message}`); }
}

(async () => {
  console.log('key:', env.GROQ_API_KEY ? `var (${env.GROQ_API_KEY.slice(0, 8)}...)` : 'YOK');
  await test('openai/gpt-oss-120b', true);
  await test('openai/gpt-oss-120b', false);
  await test('qwen/qwen3.8-27b', true);
  await test('openai/gpt-oss-20b', true);
  process.exit(0);
})();
