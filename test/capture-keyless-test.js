'use strict';
// captureCandidate anahtarsiz entegrasyon testi:
// - TWITCH_CLIENT_ID/TWITCH_APP_TOKEN bosken twitch adayi yt-dlp ile kesiliyor mu?
const { loadEnv } = require('../src/lib/util');
loadEnv();
const { captureCandidate, probe } = require('../src/lib/clipper');
const fs = require('fs');

(async () => {
  const noKeys = !process.env.TWITCH_CLIENT_ID && !process.env.TWITCH_APP_TOKEN;
  console.log(`anahtarlar: CLIENT_ID=${process.env.TWITCH_CLIENT_ID ? 'VAR' : 'YOK'} APP_TOKEN=${process.env.TWITCH_APP_TOKEN ? 'VAR' : 'YOK'} (test bunu dogruluyor)`);

  const cand = { id: 'ytdlp-test-' + Date.now(), platform: 'twitch', channel: 'xqc' };
  const t0 = Date.now();
  const cap = await captureCandidate(cand, { durSec: 15, clipPadSec: 5, leadSec: 0 });
  const dt = ((Date.now() - t0) / 1000).toFixed(1);

  if (!cap.file) {
    console.log(`FAIL - dosya yok: ${cap.error} (${dt}s)`);
    process.exit(1);
  }
  const st = fs.statSync(cap.file);
  const p = cap.probe || await probe(cap.file);
  console.log(`OK - method=${cap.method} sure=${p.duration.toFixed(1)}s boyut=${(st.size / 1024 / 1024).toFixed(1)}MB sure-olcum=${dt}s`);

  const ok = cap.method === 'yt-dlp' && p.duration >= 8 && p.duration <= 25 && st.size > 500000;
  console.log(`TEST ${ok ? 'PASS' : 'FAIL'} - method=yt-dlp, sure 8-25s araliginda, dosya > 0.5MB`);
  if (noKeys) console.log('NOT: hicbir Twitch anahtari kullanilmadi (tamamen anonim)');
  process.exit(ok ? 0 : 1);
})();
