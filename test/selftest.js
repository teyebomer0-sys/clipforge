#!/usr/bin/env node
'use strict';
/*
  test/selftest.js - tum hattin kaniti (keysiz calisir)
  kapsar: settings/env, metrics z-score, queue CRUD, scorer heuristik,
          trend modu filtergraph, SEO meta, onay kapiisi, feedback analizi,
          renderer (gercek ffmpeg), QA mekanik
*/
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
const failures = [];

function t(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then((v) => { pass++; console.log(`  ✅ ${name}`); return v; }) // fn'in donus degerini koru (.then zincirleri icin)
    .catch((e) => { fail++; failures.push(`${name}: ${e.message}`); console.log(`  ❌ ${name}\n     ${e.message}`); });
}

function section(s) { console.log(`\n=== ${s} ===`); }

(async () => {
  // ---- 1) ortam/yukleyiciler ----
  section('ORTAM');
  const { settings, loadEnv, hmToMinutes, ensureDirs, loadJson } = require('../src/lib/util');
  await t('settings.json yuklendi', () => {
    const st = settings();
    assert.ok(st.batchTimes && st.batchTimes.length === 3, 'batchTimes 3 adet');
    assert.ok(st.trendModes.length >= 5, '>=5 trend modu');
    assert.strictEqual(st.scoreThreshold, 70);
    assert.deepStrictEqual(st.batchTimes, ['14:00', '19:00', '00:00']);
  });
  await t('hmToMinutes', () => {
    assert.strictEqual(hmToMinutes('14:00'), 840);
    assert.strictEqual(hmToMinutes('00:00'), 0);
    assert.strictEqual(hmToMinutes('99:99'), null);
  });
  await t('gunluk karisim: coklu kanal + karisik secim', () => {
    const st = settings();
    const ch = (st.ytSourceChannels || []).map((c) => String(c).toLowerCase());
    for (const k of ['elraenn', 'erayozkenar', 'kaicenatlive', 'ishowspeed']) {
      assert.ok(ch.includes(k), `${k} ytSourceChannels icinde yok`);
    }
    assert.strictEqual(st.ytDaily.mix, true, 'ytDaily.mix acik olmali');
    assert.ok(st.ytDaily.channelsPerRun >= 1, 'channelsPerRun');
    for (const k of ['elraenn', 'eray', 'kaicenat', 'ishowspeed']) {
      const p = st.camLayouts[k];
      assert.ok(p && Number(p.w) > 0 && Number(p.h) > 0, `${k} kamera profili`);
    }
    const { mixChannels, distributeCount, pickVideo } = require('../bin/ytclips');
    assert.strictEqual(mixChannels(['a', 'b', 'c', 'd'], 2, () => 0.5).length, 2);
    assert.deepStrictEqual(distributeCount(5, 2), [3, 2]);
    const v = pickVideo([{ id: 'x', duration: 300, title: 'IRL vlog' }, { id: 'y', duration: 900, title: 'GTA 6 stream' }]);
    assert.strictEqual(v.id, 'y', 'GTA icerigi once secilmeli');
  });
  await t('.env.example tum anahtar yuvalarini iceriyor (PIN kaldirildi)', () => {
    const e = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
    for (const k of ['TWITCH_CLIENT_ID', 'YOUTUBE_API_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN', 'GROQ_API_KEY', 'GEMINI_API_KEY']) {
      assert.ok(e.includes(k), `${k} eksik`);
    }
    assert.ok(!e.includes('PANEL_PIN'), 'PANEL_PIN kaldirilmali (panel artik PINsiz)');
  });
  await t('.env (varsa) yuklenir, depoyu kirletmez', () => {
    loadEnv(); // hata atmamali
    assert.ok(true);
  });

  // ---- 2) L0 metrics ----
  section('L0 METRICS (z-score hizlanma)');
  const { ChannelMetrics } = require('../src/lib/metrics');
  await t('sessiz kanal tetiklemez', () => {
    let clock = 1000000000000;
    const m = new ChannelMetrics({ zThreshold: 3, minMsgForTrigger: 4, now: () => clock });
    for (let i = 0; i < 300; i++) { clock += 5000; m.push({ user: 'u' + (i % 5), text: 'selam', emotes: 0, ts: clock }); }
    clock += 2000;
    for (let i = 0; i < 3; i++) { clock += 300; m.push({ user: 'x' + i, text: 'hey', emotes: 1, ts: clock }); }
    const st = m.evaluate();
    assert.strictEqual(st.trigger, false, `tetiklememeliydi z=${st.z}`);
    assert.ok(st.baselineRate > 0, 'baseline olcusu var');
  });
  await t('hizlanma aninda tetikler (z >= 3)', () => {
    let clock = 2000000000000;
    const m = new ChannelMetrics({ zThreshold: 3, minMsgForTrigger: 4, cooldownSec: 300, now: () => clock });
    // 5 dk sessiz taban: 10 sn'de 1 mesaj
    for (let i = 0; i < 50; i++) { clock += 6000; m.push({ user: 'u' + (i % 8), text: 'naber', emotes: 0, ts: clock }); }
    clock = Math.floor(clock / 1000) * 1000 + 1000;
    // hizlanma: 10 sn'de 40 mesaj, 18 farkli kisi, emote cok
    for (let i = 0; i < 40; i++) { clock += 250; m.push({ user: 'hype' + i, text: 'OMEGALUL LETSGOOO', emotes: 3, ts: clock }); }
    const st = m.evaluate();
    assert.ok(st.z >= 3, `z=${st.z} >= 3 olmali`);
    assert.strictEqual(st.trigger, true, 'trigger olmali');
    assert.ok(st.uniqueSpeakers >= 10, `konusmaci=${st.uniqueSpeakers}`);
    assert.ok(st.windowCount >= 10, 'pencere mesaji yeterli');
    return st;
  }).then((st) => {
    // cooldown ayni tick'te ikinci tetiklemeyi engeller
    return t('cooldown ikinci tetigi engeller', () => {
      const st2 = { z: 9 };
      // ayni clock ile tekrar evaluate → inCooldown
      const m2 = new ChannelMetrics({ now: () => Date.now(), cooldownSec: 300 });
      m2.lastTriggerAt = Date.now();
      const r = m2.evaluate();
      assert.strictEqual(r.inCooldown, true);
      assert.strictEqual(r.trigger, false);
    });
  });

  // ---- 3) scorer heuristik ----
  section('L1 SCORER');
  const { heuristicScore, scoreCandidate } = require('../src/lib/scorer');
  await t('guclu sinyal yuksek skor verir', () => {
    const s = heuristicScore({ z: 6, windowCount: 40, uniqueSpeakers: 18, emoteRatio: 2.0 });
    assert.ok(s >= 70, `skor=${s} >= 70 olmali`);
  });
  await t('zayif sinyal esigi gecmez', () => {
    const s = heuristicScore({ z: 0.5, windowCount: 2, uniqueSpeakers: 1, emoteRatio: 0 });
    assert.ok(s < 70, `skor=${s} < 70 olmali`);
  });
  await t('scoreCandidate keysiz heuristik dondurur', async () => {
    const r = await scoreCandidate({
      channel: 'test', metrics: { z: 5, windowCount: 30, uniqueSpeakers: 12, emoteRatio: 1.5, winRate: 3, baselineRate: 0.3 },
      chat: ['a: lol', 'b: NO WAY'], settings: {}, env: {},
    });
    assert.strictEqual(r.method, 'heuristic');
    assert.ok(r.score >= 70, `skor=${r.score}`);
    assert.ok(r.reason.length > 5, 'gerekce var');
  });

  // ---- 4) queue (SQLite) ----
  section('KUYRUK (node:sqlite)');
  const { createQueue } = require('../src/lib/queue');
  const dbFile = path.join(ROOT, 'data', 'selftest-queue.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  let q, cid;
  await t('aday ekle/listele', () => {
    q = createQueue(dbFile);
    cid = q.addCandidate({ platform: 'twitch', channel: 'kanalx', score: 91, reason: 'test', metrics: { z: 4 }, chatExcerpt: ['a: b'] });
    const got = q.get(cid);
    assert.strictEqual(got.channel, 'kanalx');
    assert.strictEqual(got.status, 'queued');
    assert.strictEqual(q.list('queued').length, 1);
  });
  await t('durum gecisleri clipped→rendered→published', () => {
    q.setClip(cid, 'C:/tmp/c.mp4'); assert.strictEqual(q.get(cid).status, 'clipped');
    q.setOutput(cid, 'C:/tmp/o.mp4'); assert.strictEqual(q.get(cid).status, 'rendered');
    q.setPublished(cid, 'https://youtube.com/watch?v=abc'); assert.strictEqual(q.get(cid).status, 'published');
    const s = q.stats(); assert.strictEqual(s.published, 1);
  });
  await t('hata durumu + feedback upsert', () => {
    const c2 = q.addCandidate({ platform: 'youtube', channel: 'y', score: 75, reason: 'r' });
    q.setError(c2, 'test hata'); assert.strictEqual(q.get(c2).status, 'error');
    q.addFeedback({ video_id: 'v1', url: 'u', title: 't', score: 90, trend_mode: 'beyinbiyak', views: 10, likes: 1 });
    q.addFeedback({ video_id: 'v1', url: 'u', title: 't', score: 90, trend_mode: 'beyinbiyak', views: 999, likes: 5 });
    const fb = q.feedback();
    assert.strictEqual(fb.length, 1, 'upsert tek satir tuttu');
    assert.strictEqual(fb[0].views, 999);
  });
  await t('event log yazildi', () => {
    const ev = q.events(10);
    assert.ok(ev.length >= 2, 'event sayisi');
  });

  // ---- 5) trend modlari / filtergraph ----
  section('L2 EDITOR (trend modlari)');
  const { MODES, buildFiltergraph, escapeDrawtext, fallbackPlan, renderClip, W, H } = require('../src/lib/editor');
  const st = settings();
  await t('tanimli tum modlar filtergraph uretiyor', () => {
    for (const mode of st.trendModes) {
      assert.ok(MODES[mode], `mod tanimi yok: ${mode}`);
      const plan = { trend_mode: mode, captions: ['KOMIK', 'AN', 'BURASI'], zoom_points: [3, 6], hook: 'IZLE' };
      const { filter, map } = buildFiltergraph({ mode, plan, duration: 30, font: 'C:\\Windows\\Fonts\\arialbd.ttf', channel: 'kanalx' });
      assert.ok(filter.includes('scale=1080:1920'), `${mode}: dikey yapi yok`);
      assert.ok(filter.includes('drawtext'), `${mode}: altyazi yok`);
      assert.ok(filter.includes('[aout]'), `${mode}: ses yok`);
      assert.ok(map.includes('[vout]'), `${mode}: video map yok`);
      assert.strictEqual(filter.split(';').length > 6, true, `${mode}: filtre zinciri kisa`);
    }
  });
  await t('derin-ses modu sesi loudnorm ile normalize eder (v2)', () => {
    const { filter } = buildFiltergraph({ mode: 'derin-ses', plan: { captions: ['x'], zoom_points: [] }, duration: 20, font: null, channel: 'k' });
    assert.ok(filter.includes('loudnorm'), 'loudnorm yok');
    assert.ok(!filter.includes('asetrate'), 'bozuk pitch shift kaldi');
  });
  await t('plan fallback (LLM yokken) gecerli mod seciyor', () => {
    const p = fallbackPlan({ trendModes: st.trendModes, channel: 'k', duration: 25 });
    assert.ok(st.trendModes.includes(p.trend_mode), `secilen mod ${p.trend_mode} listede degil`);
    assert.ok(p.captions.length >= 1 && p.title);
  });
  await t('drawtext kacis noktalama', () => {
    assert.ok(escapeDrawtext("a:b,c'").includes('\\:'));
  });

  // ---- 6) gercek render (ffmpeg) ----
  section('RENDER (gercek ffmpeg)');
  const { ffmpegPath } = require('../src/lib/clipper');
  const tmpOut = path.join(ROOT, 'data', 'out', 'selftest-render.mp4');
  let rendered = null;
  await t('ffmpeg surumu okunur', () => {
    const v = execFileSync(ffmpegPath(), ['-version'], { encoding: 'utf8' });
    assert.ok(v.startsWith('ffmpeg version'), 'ffmpeg calismiyor');
    return v.split('\n')[0];
  }).then((v) => console.log(`     ${v}`));
  await t('girdi uretilir (1920x1080, 25sn)', () => {
    const src = path.join(ROOT, 'data', 'out', 'selftest-src.mp4');
    if (!fs.existsSync(src) || fs.statSync(src).size < 1000) {
      execFileSync(ffmpegPath(), ['-y', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=25',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=25',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);
    }
    assert.ok(fs.existsSync(src));
  });
  await t('renderClip: 1080x1920 dikey + <=59sn', async () => {
    const src = path.join(ROOT, 'data', 'out', 'selftest-src.mp4');
    const plan = fallbackPlan({ trendModes: st.trendModes, channel: 'selftest', duration: 25 });
    plan.zoom_points = [5, 12];
    plan.captions = ['BU ANI IZLE', 'KOMIK PUNCHLINE', 'ABONE OL'];
    plan.hook = 'DIREK BASLA';
    const t0 = Date.now();
    rendered = await renderClip({ input: src, output: tmpOut, plan, mode: plan.trend_mode, channel: 'selftest' });
    const ms = Date.now() - t0;
    assert.strictEqual(rendered.width, W);
    assert.strictEqual(rendered.height, H);
    assert.ok(rendered.duration <= 59.6, `sure ${rendered.duration}`);
    assert.ok(rendered.size > 50000, 'dosya boyutu');
    return `${rendered.duration.toFixed(1)}s ${Math.round(rendered.size / 1024)}KB ${ms}ms [${plan.trend_mode}]`;
  }).then((info) => console.log(`     cikti: ${info}`));

  // ---- 7) QA ----
  section('QA');
  const { runQa, mechanicalQa } = require('../src/lib/qa');
  await t('mekanik QA render gecmis dosyayi gecirir', async () => {
    if (!rendered) throw new Error('once render testi gecmeli');
    const r = await mechanicalQa(rendered.output);
    assert.strictEqual(r.ok, true, `issues: ${r.issues.join('; ')}`);
    assert.strictEqual(r.wh, '1080,1920');
    assert.strictEqual(r.hasAudio, true);
  });
  await t('sure asimi tespiti', async () => {
    const long = path.join(ROOT, 'data', 'out', 'selftest-long.mp4');
    if (!fs.existsSync(long)) {
      execFileSync(ffmpegPath(), ['-y', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=70', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', long]);
    }
    const r = await mechanicalQa(long);
    assert.strictEqual(r.ok, false);
    assert.ok(r.issues.some((i) => i.includes('sure asildi')), 'sure suresi yakalanmali');
  });
  await t('runQa keysiz mekanik modda gecer', async () => {
    const r = await runQa({ file: rendered.output, plan: {}, env: {} });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.pass, true);
    assert.strictEqual(r.method, 'mekanik');
  });

  // ---- 8) SEO + onay kapiisi ----
  section('YAYIN (SEO + onay kapiisi)');
  const { seoMeta, permissionOf, needsApproval, pushApproval, loadApprovals, decideApproval } = require('../src/lib/publish');
  await t('seoMeta baslik/aciklama/etiket uretir', () => {
    const m = seoMeta({ title: 'KanalX - viral an', channel: 'kanalx', reason: 'hype patlamasi', trendMode: 'meme-kesme' });
    assert.ok(m.title.length <= 100);
    assert.ok(m.description.includes('#shorts'));
    assert.ok(m.tags.includes('kanalx') && m.tags.includes('meme-kesme'));
    assert.ok(m.tags.length <= 28);
  });
  await t('permission granted/unknown/denied mantigi', () => {
    const streamers = { channels: [{ login: 'izinli', permission: 'granted' }, { login: 'yasak', permission: 'denied' }] };
    assert.strictEqual(permissionOf('izinli', streamers), 'granted');
    assert.strictEqual(permissionOf('bilinmeyen', streamers), 'unknown');
    assert.strictEqual(needsApproval({ permission: 'granted' }, streamers, { approvalRequiredForUnknown: true }), false);
    assert.strictEqual(needsApproval({ permission: 'unknown' }, streamers, { approvalRequiredForUnknown: true }), true);
    assert.strictEqual(needsApproval({ permission: 'unknown' }, streamers, { approvalRequiredForUnknown: false }), false);
  });
  await t('onay kuyrugu: ekle → karar → gecmis', () => {
    pushApproval({ id: 'c-test-1', platform: 'twitch', channel: 'yeni', score: 80, reason: 'r' }, 'C:/x.mp4', { title: 'T' });
    const a = loadApprovals();
    assert.ok(a.pending.some((p) => p.id === 'c-test-1'), 'beklemede');
    const item = decideApproval('c-test-1', true);
    assert.strictEqual(item.decision, 'approved');
    const b = loadApprovals();
    assert.ok(!b.pending.some((p) => p.id === 'c-test-1'), 'kuyruktan cikti');
    assert.ok(b.history.some((p) => p.id === 'c-test-1'), 'gecmiste');
    decideApproval('yok-boyle-biri', false); // hata atmamali
  });

  // ---- 9) feedback analiz ----
  section('FEEDBACK');
  const { analyzeFeedback } = require('../src/lib/report');
  await t('en iyi trend modu + skor insight', () => {
    const rows = [
      { video_id: '1', trend_mode: 'beyinbiyak', score: 85, views: 5000, likes: 300 },
      { video_id: '2', trend_mode: 'beyinbiyak', score: 88, views: 4000, likes: 250 },
      { video_id: '3', trend_mode: 'derin-ses', score: 72, views: 500, likes: 20 },
      { video_id: '4', trend_mode: 'derin-ses', score: 74, views: 300, likes: 10 },
    ];
    const a = analyzeFeedback(rows);
    assert.strictEqual(a.modes[0].mode, 'beyinbiyak', 'en iyi mod');
    assert.ok(a.insight.includes('skor'), 'insight uretildi');
  });

  // ---- 10) watcher entegrasyon (sahte mesajlar) ----
  section('WATCHER (entegrasyon)');
  const { Watcher } = require('../src/lib/watcher');
  await t('sahte IRC akisinda aday kuyruga dusuyor', async () => {
    const testDb = path.join(ROOT, 'data', 'selftest-watcher.db');
    if (fs.existsSync(testDb)) fs.unlinkSync(testDb);
    const wq = createQueue(testDb);
    let clock = 3000000000000;
    const w = new Watcher({ env: {}, queue: wq, tickMs: 50, injectClock: () => clock });
    // 1) 5 dk sessiz taban
    for (let i = 0; i < 60; i++) { clock += 5000; w._onTwitchMsg({ user: 'u' + (i % 6), channel: 'populer', text: 'naber', emotes: 0, ts: clock }); }
    // 2) hizlanma
    for (let i = 0; i < 45; i++) { clock += 200; w._onTwitchMsg({ user: 'f' + i, channel: 'populer', text: 'LOL WHATTT spammed', emotes: 4, ts: clock }); }
    // tek tick degerlendir
    await w._tick();
    // aday asenkron eklenebilir -> bekle
    for (let i = 0; i < 40 && wq.list('queued').length === 0; i++) await new Promise((r) => setTimeout(r, 25));
    const got = wq.list('queued');
    assert.ok(got.length >= 1, `kuyrukta aday yok (istatistik: ${JSON.stringify(w.stats)})`);
    assert.ok(got[0].score >= 70, `skor ${got[0].score}`);
    assert.strictEqual(got[0].platform, 'twitch');
    assert.ok(JSON.parse(got[0].chat_excerpt).length > 0, 'sohbet kesiti var');
    return `skor=${got[0].score} z=${JSON.parse(got[0].metrics).z}`;
  }).then((info) => console.log(`     ${info}`));

  // ---- ozet ----
  console.log('\n' + '='.repeat(60));
  console.log(`SELFTEST: ${pass} GECTI, ${fail} KALDI`);
  if (fail) {
    console.log('KALANLAR:');
    failures.forEach((f) => console.log('  - ' + f));
  }
  console.log('='.repeat(60));
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('SELFTEST CRASH:', e);
  process.exit(2);
});
