'use strict';
// Gercek anahtarla L1 (scoreCandidate) + L2 (llmEditPlan) entegrasyon testi
const fs = require('fs');
const path = require('path');
const env = Object.fromEntries(
  fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8')
    .split(/\r?\n/).filter((l) => l.includes('=') && !l.startsWith('#'))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).trim()]; })
);
const { scoreCandidate } = require('../src/lib/scorer');
const { llmEditPlan } = require('../src/lib/editor');

(async () => {
  console.log('key:', env.GROQ_API_KEY ? `var (${env.GROQ_API_KEY.slice(0, 8)}...)` : 'YOK');
  let pass = 0, fail = 0;

  // --- L1: skor + LLM gerekce ---
  try {
    const r = await scoreCandidate({
      channel: 'testkanal',
      metrics: { windowCount: 38, uniqueSpeakers: 34, emoteRatio: 2.95, z: 18.4, spikes: 1, avgWindow: 4 },
      chat: ['POGCHAMP', 'WTF was that', 'KEKW kekw kekw', 'clip it!', 'omgactual', 'hypeeeee'],
      settings: { minScore: 70, useLlm: true },
      env,
    });
    const ok = typeof r.score === 'number' && r.reason && r.reason.length > 5;
    console.log(`L1 scoreCandidate -> skor=${r.score} gerekce="${r.reason}"`);
    ok ? pass++ : fail++;
  } catch (e) { console.log('L1 HATA:', e.message); fail++; }

  // --- L2: edit plani ---
  try {
    const p = await llmEditPlan({
      channel: 'testkanal',
      reason: 'sohbet patlamasi, 38 mesaj/10s',
      chat: ['POGCHAMP', 'WTF was that', 'clip it!', 'omgactual'],
      trendModes: ['beyinbiyak', 'halay', 'sigma'],
      apiKey: env.GROQ_API_KEY,
    });
    const ok = p && p.trend_mode && Array.isArray(p.captions) && p.captions.length > 0 && p.title;
    console.log(`L2 llmEditPlan -> mode=${p && p.trend_mode} hook="${p && p.hook}" baslik="${p && p.title}"`);
    console.log(`   captions: ${JSON.stringify(p && p.captions)} zoom: ${JSON.stringify(p && p.zoom_points)}`);
    ok ? pass++ : fail++;
  } catch (e) { console.log('L2 HATA:', e.message); fail++; }

  console.log(`\nSONUC: ${pass}/${pass + fail} GECTI`);
  process.exit(fail === 0 ? 0 : 1);
})();
