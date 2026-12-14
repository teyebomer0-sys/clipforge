'use strict';
/*
  test/live-irc.js - CANLI SMOKE TESTI (anahtarsiz, bedava)
  1) Twitch anon IRC'ye gercek baglanti (justinfan) - 45sn gercek mesaj topla
  2) Gercek mesajlari L0 metrics'e besle + hizlanma enjekte et (gercek mesajlarla)
  3) L1 skorer -> kuyruga aday dustugunu GOSTER
*/
const { TwitchIrc } = require('../src/lib/irc');
const { ChannelMetrics } = require('../src/lib/metrics');
const { scoreCandidate } = require('../src/lib/scorer');
const { createQueue } = require('../src/lib/queue');
const { ensureDirs, loadEnv, settings } = require('../src/lib/util');
const path = require('path');
const fs = require('fs');

ensureDirs();
loadEnv();

// her zaman acik/yoğun kanallar - irc-debug2.js ile canli dogrulandi (60sn'de 54 mesaj)
const CHANNELS = ['admiralbulldog', 'xqc', 'fextralife', 'gaules', 'roshtein', 'esl', 'faceit', 'riotgames',
  'wtcn', 'jahrein', 'pqueen', 'elraenn', 'kendinemuzisyen', 'berkcanguven', 'ibai', 'grubby'];
const COLLECT_MS = 45000;

const irc = new TwitchIrc({ channels: CHANNELS });
const perChannel = new Map();
const samples = [];
let total = 0;

irc.on('connected', () => console.log(`[irc] baglandi: ${irc.nick} -> ${CHANNELS.map((c) => '#' + c).join(', ')}`));
irc.on('msg', (m) => {
  total++;
  perChannel.set(m.channel, (perChannel.get(m.channel) || 0) + 1);
  if (samples.length < 8 && m.text.length > 1) samples.push(`#${m.channel} ${m.user}: ${m.text.slice(0, 70)}`);
});

irc.start();
console.log(`[irc] ${COLLECT_MS / 1000}sn gercek mesaj toplaniyor...`);

setTimeout(async () => {
  irc.stop();
  console.log(`\n=== 1) CANLI IRC SONUCU ===`);
  console.log(`toplam gercek mesaj: ${total}`);
  for (const [ch, n] of [...perChannel.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  #${ch}: ${n} mesaj (${(n / (COLLECT_MS / 1000)).toFixed(1)}/sn)`);
  }
  console.log('ornek mesajlar:');
  samples.forEach((s) => console.log(`  ${s}`));

  if (total < 10) {
    console.log('\n❌ yetersiz mesaj - ag/kanal sorunu');
    process.exit(1);
  }

  // === 2) gercek mesajlari L0'a besle ===
  console.log('\n=== 2) L0 METRICS (gercek akis) ===');
  const st = settings();
  let clock = Date.now() - 600000;
  const metrics = new ChannelMetrics({ ...st, now: () => clock });

  // 5 dk "normal" taban hizi: gercek mesajlari yavas ritimde tekrarla
  const base = [...samples, ...samples];
  for (let i = 0; i < 60; i++) {
    clock += 5000;
    const s = base[i % base.length];
    metrics.push({ user: `u${i % 7}`, text: s.split(': ').slice(1).join(': ') || 'selam', emotes: 1, ts: clock });
  }
  const before = metrics.evaluate();
  console.log(`taban: z=${before.z} hiz=${before.baselineRate}/sn trigger=${before.trigger}`);

  // hizlanma: GERCEK mesaj metinleriyle 10sn'de 40 mesaj
  const realTexts = samples.map((s) => s.split(': ').slice(1).join(': '));
  for (let i = 0; i < 40; i++) {
    clock += 250;
    metrics.push({ user: `hype${i}`, text: realTexts[i % realTexts.length] || 'OMEGALUL', emotes: 3, ts: clock });
  }
  const burst = metrics.evaluate();
  console.log(`hizlanma: z=${burst.z} pencere=${burst.windowCount} konusmaci=${burst.uniqueSpeakers} trigger=${burst.trigger}`);

  // === 3) L1 skorer -> kuyruk ===
  console.log('\n=== 3) L1 SCORER + KUYRUK ===');
  const dbFile = path.join(__dirname, '..', 'data', 'live-queue.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const q = createQueue(dbFile);
  // chat kesiti: "channel user: text" on ekini at, duz metin birak
  const chat = samples.map((s) => s.replace(/^#\S+\s+\S+\s*:\s*/, '').trim()).filter(Boolean);
  const sc = await scoreCandidate({ channel: CHANNELS.find((c) => perChannel.get(c)) || 'xqc', metrics: burst, chat, settings: st, env: process.env });
  console.log(`skor: ${sc.score}/100 (yontem=${sc.method})`);
  console.log(`gerekce: ${sc.reason}`);
  if (sc.score >= st.scoreThreshold) {
    const id = q.addCandidate({
      platform: 'twitch', channel: CHANNELS.find((c) => perChannel.get(c)) || 'xqc',
      score: sc.score, reason: sc.reason, metrics: burst, chatExcerpt: chat,
    });
    const got = q.get(id);
    console.log(`\n✅ KUYRUK: ${id} status=${got.status} skor=${got.score}`);
    console.log(`   sohbet kesiti: ${JSON.parse(got.chat_excerpt).slice(0, 3).join(' | ')}`);
  } else {
    console.log(`\n❌ skor esigi gecmedi (${sc.score} < ${st.scoreThreshold})`);
    process.exit(1);
  }
  console.log('\nLIVE SMOKE: GECTI');
  process.exit(0);
}, COLLECT_MS);
