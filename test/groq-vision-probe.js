'use strict';
// GROQ VISION: GEMINI_API_KEY'i tamamen gereksiz birakir mi? (mevcut anahtarla)
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// .env yukle
try {
  const envTxt = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8');
  for (const line of envTxt.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch (_) {}

const FFMPEG = path.join(os.homedir(), "Desktop", "New folder", "deneme", "gta6-kit", "tools", "ffmpeg-9.0.2-essentials_build", "bin", "ffmpeg.exe");
const SRC = path.join(__dirname, '..', 'data', 'out', 'selftest-render.mp4');
const FRAME = path.join(__dirname, '..', 'data', 'out', 'groq-vision-frame.jpg');

// kare al
if (!fs.existsSync(FRAME)) {
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-ss', '1', '-i', SRC, '-frames:v', '1', '-q:v', '4', FRAME]);
}
const b64 = fs.readFileSync(FRAME).toString('base64');
console.log(`kare: ${FRAME} (${b64.length} b64 chars)`);

const MODELS = [
  'meta/llama-4-scout-17b-16e-instruct',
  'meta/llama-4-maverick-17b-128e-instruct',
  'llava-v1.5-7b-chat',
];

async function tryModel(model) {
  const body = {
    model,
    messages: [{
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } },
        { type: 'text', text: 'Bu bir TikTok/Shorts kligi karesi. SADECE JSON don: {"score":0-10,"caption_ok":true,"funny":true,"issue":"<=80 karakter"}. Dikey kadraj uygun mu, altyazi okunur mu?' },
      ],
    }],
    temperature: 0.2,
    max_tokens: 300,
  };
  try {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    const t = await r.text();
    if (!r.ok) {
      console.log(`[${model}] HTTP ${r.status} | ${t.slice(0, 200)}\n`);
      return null;
    }
    const j = JSON.parse(t);
    const txt = j.choices?.[0]?.message?.content || '';
    console.log(`[${model}] HTTP 200 | usage=${JSON.stringify(j.usage)} `);
    console.log(`  yanit: ${txt.slice(0, 300)}\n`);
    try {
      const m = txt.match(/\{[\s\S]*\}/);
      const parsed = JSON.parse(m[0]);
      return { model, parsed };
    } catch (_) { return { model, raw: txt }; }
  } catch (e) {
    console.log(`[${model}] HATA ${e.message}\n`);
    return null;
  }
}

(async () => {
  const out = [];
  for (const m of MODELS) {
    const r = await tryModel(m);
    if (r) out.push(r);
  }
  console.log('OZET:', JSON.stringify(out.map((o) => ({ model: o.model, parsed: o.parsed || o.raw?.slice(0, 80) })), null, 2));
  process.exit(0);
})();
