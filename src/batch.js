'use strict';
/*
  batch.js - MOTOR 2: gunde 3 kez isleme/yayin hatti
  kuyruk -> klip kes -> L2 montaj (trend mod) -> QA -> onay/yayin -> rapor.log
  Kaynak video yokken (henuz key yokken) hatti test etmek icin --demo destegi:
  sentetik 16:9 kaynak + sahte aday ile montaj/QA/onay ucunun tamami kosulur.
*/
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { createQueue } = require('./lib/queue');
const { captureCandidate, ffmpegPath } = require('./lib/clipper');
const { editCandidate } = require('./lib/editor');
const { runQa } = require('./lib/qa');
const { publishCandidate, permissionOf } = require('./lib/publish');
const { writeBatchReport, statsLine, fetchVideoStats, analyzeFeedback } = require('./lib/report');
const { loadEnv, settings, loadStreamers, ensureDirs, DATA, nowIso } = require('./lib/util');
const quota = require('./lib/quota');

// --- aday isleme: montaj -> QA -> onay/yayin ---
async function processOne({ cand, clipFile, env, st, queue, streamers, opts, push, ok }) {
  // 2) L2 MONTAJ (trend modu)
  const edit = await editCandidate({ cand, sourceFile: clipFile, env, settings: st });
  queue.setOutput(cand.id, edit.output, edit.plan.trend_mode);
  ok.rendered++;
  push(`  montaj OK [${edit.plan.trend_mode}] ${edit.duration.toFixed(1)}s${edit.plan._fallback ? ' (planner fallback)' : ''}`);

  // 3) QA
  const qa = await runQa({ file: edit.output, plan: edit.plan, env });
  if (!qa.ok) {
    queue.setError(cand.id, `QA: ${qa.issues.join('; ')}`);
    push(`  QA FAIL: ${qa.issues.join('; ')}`);
    ok.failed++;
    return;
  }
  if (qa.pass === false) {
    queue.setError(cand.id, `QA vision reddetti: ${(qa.issues || []).join('; ')}`);
    ok.failed++;
    return;
  }
  push(`  QA OK (${qa.method}${qa.vision ? ` vision=${qa.vision.score}/10` : ''})`);

  // 4) ONAY / YAYIN
  const res = await publishCandidate({
    cand, output: edit.output, plan: edit.plan,
    env, settings: st, streamers,
    skipApproval: opts.skipApproval === true,
  });
  if (res.quotaBlocked) {
    queue.setStatus(cand.id, 'approval');
    ok.pendingApproval++;
    push(`  ⛔ KOTA: ${res.message} - klip onayda bekliyor`);
  } else if (res.pendingApproval) {
    queue.setStatus(cand.id, 'approval');
    ok.pendingApproval++;
    push(`  ⏳ ONAY KUYRUGU (permission=${permissionOf(cand.channel, streamers)})`);
  } else if (res.youtube && res.youtube.url) {
    queue.setPublished(cand.id, res.youtube.url);
    ok.published++;
    push(`  ✅ YAYIN: ${res.youtube.url}`);
    queue.addFeedback({
      video_id: res.youtube.id, url: res.youtube.url, title: res.meta.title,
      score: cand.score, trend_mode: edit.plan.trend_mode, views: 0, likes: 0,
    });
  } else if (res.youtube && res.youtube.stub) {
    queue.setPublished(cand.id, res.youtube.url || `stub:${cand.id}`);
    ok.published++;
    push(`  📝 stub yayin kaydedildi`);
  } else if (res.skipped) {
    queue.setStatus(cand.id, 'rejected');
    push(`  ⛔ atlandi: ${res.skipped}`);
  } else {
    const err = res.youtube?.error || 'yayin sonucu yok (platformlar kapali/anahtar eksik)';
    queue.setError(cand.id, err);
    push(`  ⏳ yayın beklemeye alındı: ${err}`);
    ok.pendingApproval++;
  }
}

async function runBatch(opts = {}) {
  loadEnv();
  ensureDirs();
  const env = process.env;
  const st = settings();
  const queue = opts.queue || createQueue();
  const streamers = loadStreamers();
  const lines = [];
  const push = (s) => { lines.push(s); if (opts.verbose !== false) console.log(s); };

  push(`MOTOR 2 basladi ${nowIso()}`);
  push(`kuyruk durumu: ${statsLine(queue.stats())}`);

  const ok = { clipped: 0, rendered: 0, published: 0, pendingApproval: 0, failed: 0 };

  // 0) duraklatma: "bugun bu kadar yeter" -> pauseUntil gecene kadar yeni klip islenmez
  const pauseUntil = st.pauseUntil ? Date.parse(st.pauseUntil) : 0;
  if (pauseUntil && Date.now() < pauseUntil) {
    push(`⏸️ duraklatma aktif (${st.pauseUntil}): bugun yeni klip islenmiyor, sonraki calistirmada devam`);
    push(`SONUC: ${JSON.stringify(ok)}`);
    writeBatchReport(lines);
    return { ok, lines };
  }

  // 0a) gunluk yukleme kotasi
  const qs = quota.status(st);
  push(`gunluk yukleme kotasi: ${qs.used}/${qs.limit} (kalan ${qs.remaining})`);

  // 0b) suresi gecmis adaylari emekliye ayir: yayin bitmis, klip kesilemez
  const expireAfter = Number(opts.expireAfterMin || st.candidateExpireMin || 360);
  const expired = typeof queue.expireStale === 'function' ? queue.expireStale(expireAfter) : 0;
  if (expired) push(`suresi gecen ${expired} aday 'expired' isaretlendi (>${expireAfter}dk, yayin bitmis)`);

  if (qs.remaining <= 0) {
    push('⛔ gunluk yukleme kotasi doldu - yeni klip uretilmedi (onaydaki klipler yarin yayinlanabilir)');
    push(`SONUC: ${JSON.stringify(ok)}`);
    writeBatchReport(lines);
    return { ok, lines };
  }

  // 0c) sadece taze adaylar (kanal hala canli olma sansi yuksek)
  const freshMin = Number(opts.freshMin || st.candidateTtlMin || 120);
  const limit = Number(opts.maxClips || st.maxClipsPerBatch || 10);
  const pool = typeof queue.listQueuedFresh === 'function'
    ? queue.listQueuedFresh(limit * 4, freshMin)
    : queue.list('queued').slice(0, limit * 4);
  // gunluk TR garantisi: TR kanallarindan gelen adaylar once islenir (en az 1 TR klip)
  const trList = (st.trChannels || []).map((s) => String(s).toLowerCase());
  const ytList = (st.ytSourceChannels || []).map((s) => String(s).toLowerCase());
  const isTr = (c) => trList.includes(String(c.channel || '').toLowerCase());
  const normCh = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const isYtSource = (c) => String(c.platform) === 'youtube' && ytList.some((y) => y && normCh(c.channel).includes(normCh(y)));
  // trOnly: yabanci adaylar hic islenmez (kuyrukta kalsa bile)
  const usable = st.trOnly ? pool.filter((c) => isTr(c) || isYtSource(c)) : pool;
  const pending = usable.slice().sort((a, b) => (isTr(b) ? 1 : 0) - (isTr(a) ? 1 : 0)).slice(0, limit);
  const trCount = pending.filter(isTr).length;
  push(`taze aday (son ${freshMin}dk): ${pool.length} - TR odakli islenecek: ${pending.length}`);
  push(`TR aday: ${trCount} (gunluk hedef >=1)${st.trOnly && pool.length > usable.length ? ` | ${pool.length - usable.length} yabanci aday atlandi` : ''}`);
  if (!trCount) push('⚠️ bugun TR adayi yok: TR kanallari su an canli/skor esiginde degil (garanti tutmadi)');
  if (!pending.length) push('yeni aday yok: watcher canli yayin bekliyor (hizli serit 30 dk\'da bir tekrar dener)');

  for (const cand0 of pending) {
    try {
      // DB satirinda demo kaynagi yok -> opts icinden ver
      const cand = { ...cand0, ...(opts.demoSources?.[cand0.id] ? { _sourceFile: opts.demoSources[cand0.id] } : {}) };
      push(`- [${cand.id}] ${cand.platform}:${cand.channel} skor=${cand.score} kesiliyor...`);

      // 1) KLIP KES
      let clipFile = cand._sourceFile || null;
      if (!clipFile) {
        const cap = await captureCandidate(cand, {
          clipPadSec: st.clipPadSec, clipMaxSec: st.clipMaxSec,
          m3u8Url: opts.m3u8Url || cand.m3u8Url,
          watchUrl: opts.watchUrl || cand.watchUrl,
          leadSec: opts.leadSec,
          clientId: env.TWITCH_CLIENT_ID, accessToken: env.TWITCH_APP_TOKEN,
          channelId: cand.channelId, startedAtMs: cand.startedAtMs,
        });
        if (!cap.file) {
          queue.setError(cand.id, `klip kaynagi yok: ${cap.error}`);
          push(`  HATA: ${cap.error}`);
          ok.failed++;
          continue;
        }
        clipFile = cap.file;
      }
      queue.setClip(cand.id, clipFile);
      ok.clipped++;

      await processOne({ cand, clipFile, env, st, queue, streamers, opts, push, ok });
    } catch (e) {
      queue.setError(cand0.id, e.message);
      push(`  HATA: ${e.message}`);
      ok.failed++;
    }
  }

  // 5) FEEDBACK: yayinlanan videolarin guncel izlenme/like verisi
  try {
    const ids = queue.feedback().map((r) => r.video_id).filter(Boolean);
    const stats = await fetchVideoStats(ids, env);
    for (const s of stats) queue.addFeedback(s);
    if (stats.length) {
      const ana = analyzeFeedback(queue.feedback());
      push(`feedback: ${stats.length} video guncellendi`);
      if (ana.insight) push(`  💡 ${ana.insight}`);
      if (ana.modes) push(`  trend mod ort: ${ana.modes.map((m) => `${m.mode}=${m.avgViews}g`).join(', ')}`);
    }
  } catch (e) { push(`feedback atlandi: ${e.message}`); }

  // 6) TEMIZLIK + RAPOR (DB satiri + medya retention)
  const kept = typeof queue.cleanupMedia === 'function' ? queue.cleanupMedia(Number(st.keepClipsHours || 72)) : 0;
  if (kept) push(`retention: ${kept} eski klip medyasi silindi (>${st.keepClipsHours || 72}sa)`);
  queue.cleanupOld(7);
  push(`SONUC: ${JSON.stringify(ok)}`);
  push(`kuyruk son: ${statsLine(queue.stats())}`);
  writeBatchReport(lines);
  return { ok, lines };
}

// demo: kaynak video olmadan hatti dogrulamak icin sentetik aday + klip
async function runDemoBatch(opts = {}) {
  loadEnv(); ensureDirs();
  const queue = createQueue();
  const existing = queue.all().find((c) => c.channel === 'demo-kanal' && c.status === 'queued');
  let candId = existing ? existing.id : null;
  if (!candId) {
    candId = queue.addCandidate({
      platform: 'twitch', channel: 'demo-kanal', score: 88,
      reason: 'DEMO: hizlanma z=5.2, 42 mesaj/10s, emote patlamasi',
      metrics: { z: 5.2, windowCount: 42, uniqueSpeakers: 17, emoteRatio: 1.4 },
      chatExcerpt: ['kullanici1: WHAT', 'kullanici2: LMAOO', 'kullanici3: CLIP IT', 'kullanici4: no wayyy'],
    });
  }
  // sentetik 16:9 "yayin" 40sn
  const src = path.join(DATA, 'clips', 'demo-source.mp4');
  if (!fs.existsSync(src)) {
    execFileSync(ffmpegPath(), ['-y', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=40',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=40',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);
  }
  const clipDir = path.join(DATA, 'clips', candId);
  fs.mkdirSync(clipDir, { recursive: true });
  const manual = path.join(clipDir, 'source.mp4');
  if (!fs.existsSync(manual)) fs.copyFileSync(src, manual);

  return runBatch({ ...opts, queue, demoSources: { [candId]: manual } });
}

module.exports = { runBatch, runDemoBatch };
