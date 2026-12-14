#!/usr/bin/env node
'use strict';
/*
  bin/ytclips.js - YouTube bolumlerinden klip cikar (GTA 6 mission videolari vb.)
  Kullanim:
    node bin/ytclips.js --channel="@GTASeriesVideos" --count=2
    node bin/ytclips.js --video="https://www.youtube.com/watch?v=XXXX" --count=3
    node bin/ytclips.js --channel=@handle --video=ID --count=2 --dry
    node bin/ytclips.js --channels=auto --count=3 --len=45 --new-only   (gunluk gorev)
      settings.ytDaily.mix=true ise --channels=auto her gun listeden rastgele
      ytDaily.channelsPerRun kanal secer ve count'u kanallara esit dagitir
      (or. 5 klip -> 3+2). Karisimi elle denemek icin: --per-run=3
    node bin/ytclips.js --videos=ID1,ID2,ID3 --count=2 --len=45          (belirli VOD/yayinlar)
  Cikti: aday -> montaj (editor v4) -> onay kuyrugu (telif kapisi korunur)
*/
const fs = require('fs');
const path = require('path');
const { createQueue } = require('../src/lib/queue');
const { editCandidate } = require('../src/lib/editor');
const { pushApproval } = require('../src/lib/publish');
const { loadEnv, settings, ensureDirs, loadJson, saveJson, DATA, log } = require('../src/lib/util');
const yts = require('../src/lib/ytsource');

function arg(name, def) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.split('=').slice(1).join('=');
  const i = process.argv.indexOf(`--${name}`);
  if (i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  return def;
}

function markerFile(channelTitle) {
  const safe = String(channelTitle || 'youtube').toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  return path.join(DATA, 'ytsource', `last-${safe}.json`);
}

// kanaldan hangi video: GTA icerigi varsa once o (IRL vlog yerine oyun yayini),
// yoksa en son uygun yukleme. 2 dk - 10 saat arasi kayitlar kabul.
function pickVideo(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const usable = list.filter((e) => e.duration >= 120 && e.duration <= 36000);
  const pool = usable.length ? usable : list;
  const gta = pool.filter((e) => /gta|grand theft auto/i.test(String(e.title || '')));
  return gta[0] || pool[0] || null;
}

// gunluk karisim: kanal listesini her gun karistir, ilk N kanali kullan
function mixChannels(list, perRun, rand = Math.random) {
  const arr = (list || []).slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  const n = Math.max(1, Math.min(arr.length, Number(perRun) || arr.length));
  return arr.slice(0, n);
}

// klip sayisini secilen kanallara esit dagit (5 klip / 2 kanal -> 3 + 2)
function distributeCount(total, n) {
  const t = Math.max(1, Math.min(6, Number(total) || 1));
  const k = Math.max(1, Number(n) || 1);
  const base = Math.floor(t / k);
  const rem = t % k;
  return Array.from({ length: k }, (_, i) => Math.max(1, base + (i < rem ? 1 : 0)));
}

// uzun bolumde sesin tamamini indirmek imkansiz (baglanti yavas):
// gunluk gorev kendi penceresini secer, her gun baska bolumden kesit gelsin diye kayar
function autoWindow(videoDur, winSec) {
  const win = Math.max(180, Math.min(1800, Number(winSec) || 480));
  const maxStart = Math.max(120, videoDur - win - 120);
  const seed = Math.floor(Date.now() / 86400000) % 6; // 0..5
  const start = Math.min(maxStart, Math.max(90, Math.round(videoDur * (0.06 + 0.14 * seed))));
  return { from: start, to: start + win };
}

async function runOne({ channelArg, videoArg, count, clipLen, audioFrom, audioTo, windowSec, dry, newOnly, queue: q }) {
  let channelTitle = 'youtube';
  let video = null;

  if (videoArg) {
    const url = /^https?:/.test(videoArg) ? videoArg : `https://www.youtube.com/watch?v=${videoArg}`;
    video = await yts.videoInfo(url);
    channelTitle = (channelArg || video.uploader || 'youtube').replace('@', '');
  } else {
    if (!channelArg) throw new Error('kanal yok: --channel veya --video ver');
    const chUrl = /^https?:/.test(channelArg) ? channelArg : `https://www.youtube.com/${channelArg.startsWith('@') ? channelArg : '@' + channelArg}`;
    const { channel, entries } = await yts.listChannelVideos({ channelUrl: chUrl, limit: 12 });
    channelTitle = channel.replace(/\s*-\s*Videos$/i, '').trim() || channel;
    video = pickVideo(entries);
    if (!video) throw new Error('kanalda uygun video bulunamadi');
    console.log(`kanal: ${channel} | video: ${video.title} (${Math.round(video.duration / 60)}dk)`);
  }

  const marker = markerFile(channelTitle);
  if (newOnly) {
    const last = loadJson(marker, null);
    // 12 saat: ayni video ayni gun iki kez islenmesin, ama ertesi gun
    // kanal yine secilirse kabul edilsin (autoWindow her gun baska saniye secer)
    const fresh = last && Date.now() - Date.parse(last.ts || 0) < 12 * 3600 * 1000;
    if (fresh && last.videoId === video.id) {
      console.log(`atlandi: ${channelTitle} - ${video.id} son 12 saatte islendi`);
      return { skipped: true, channelTitle, videoId: video.id };
    }
  }

  // pencere verilmediyse uzun bolum icin otomatik sec
  if (!(audioTo > audioFrom) && video.duration > 1500) {
    const w = autoWindow(video.duration, windowSec);
    audioFrom = w.from;
    audioTo = w.to;
  }

  console.log(`ses indiriliyor: ${video.title}${audioTo > audioFrom ? ` (${Math.round(audioFrom / 60)}-${Math.round(audioTo / 60)}. dk)` : ''}`);
  const audio = (await yts.downloadAudio({
    url: video.url,
    outFile: path.join(DATA, 'ytsource', `${video.id}${audioTo > audioFrom ? `-${audioFrom}-${audioTo}` : ''}.m4a`),
    fromSec: audioFrom,
    toSec: audioTo,
  })) || path.join(DATA, 'ytsource', `${video.id}.m4a`);

  const peaks = await yts.findLoudPeaks({ audioFile: audio, top: count, windowSec: 3, minGapSec: Math.max(45, clipLen + 12) });
  console.log(`ses zirveleri: ${peaks.map((p) => `${(p.t + audioFrom).toFixed(0)}s(${p.rms.toFixed(1)}dB)`).join(', ')}`);

  const st = settings();
  let made = 0;
  for (const p of peaks) {
    const score = yts.scoreOf(p.rms);
    const atSec = p.t + audioFrom; // ses dosyasi pencere basindan basliyor
    if (dry) {
      console.log(`[dry] ${video.id} @${atSec.toFixed(0)}s skor=${score}`);
      continue;
    }
    const cid = q.addCandidate({
      platform: 'youtube',
      channel: channelTitle,
      score,
      reason: `Ses zirvesi ${p.rms.toFixed(1)}dB (${Math.round(atSec)}. saniye) - aksiyon/patlama ani`,
      metrics: { rms: p.rms, atSec: Math.round(atSec), source: 'youtube-vod', videoId: video.id },
      chatExcerpt: [],
    });
    const dir = path.join(DATA, 'clips', cid);
    fs.mkdirSync(dir, { recursive: true });
    const srcFile = path.join(dir, 'source.mp4');
    try {
      await yts.downloadSection({ url: video.url, startSec: atSec, durSec: clipLen + 4, outFile: srcFile });
      q.setClip(cid, srcFile);
      const edit = await editCandidate({ cand: q.get(cid), sourceFile: srcFile, env: process.env, settings: st });
      q.setOutput(cid, edit.output, edit.plan.trend_mode);
      pushApproval({ ...q.get(cid), score }, edit.output, {
        title: `${channelTitle} - ${(edit.plan.title || video.title).slice(0, 70)}`,
      });
      q.setStatus(cid, 'approval'); // panel KPI/rozeti onay kuyrugu ile ayni kalsin
      made++;
      console.log(`✅ ${cid} [${edit.plan.trend_mode}] ${edit.duration.toFixed(1)}s -> onay kuyrugu`);
    } catch (e) {
      q.setError(cid, `ytclips: ${e.message}`);
      console.error(`❌ ${cid}: ${e.message}`);
    }
  }

  if (!dry && made) {
    saveJson(marker, { videoId: video.id, title: video.title, ts: new Date().toISOString(), clips: made });
  }
  log('ytsource', `${channelTitle} | ${video.id} | ${peaks.length} zirve -> ${made} klip`);
  return { made, channelTitle, videoId: video.id };
}

async function main() {
  loadEnv();
  ensureDirs();
  const st = settings();
  const q = createQueue();

  const channelsArg = arg('channels');
  const channelArg = arg('channel');
  const videoArg = arg('video');
  // birden fazla VOD (or. bir yayincinin GTA yayin kayitlari)
  const videosArg = arg('videos');
  const count = Math.max(1, Math.min(6, Number(arg('count', 3)) || 3));
  const clipLen = Math.max(15, Math.min(59, Number(arg('len', 45)) || 45));
  // uzun yayinda tum sesi indirmemek icin analiz penceresi (saniye)
  const audioFrom = Math.max(0, Number(arg('audio-from', 0)) || 0);
  const audioTo = Math.max(0, Number(arg('audio-to', 0)) || 0);
  const windowSec = Math.max(180, Number(arg('window', (st.ytDaily && st.ytDaily.windowSec) || 480)) || 480);
  const dry = process.argv.includes('--dry');
  const newOnly = process.argv.includes('--new-only');

  const base = { videoArg, count, clipLen, audioFrom, audioTo, windowSec, dry, newOnly, queue: q };

  let list = [];
  let mix = false;
  if (videosArg) {
    list = videosArg.split(',').map((v) => v.trim()).filter(Boolean);
  } else if (channelsArg) {
    list = channelsArg === 'auto'
      ? (st.ytSourceChannels || []).map((c) => String(c || '').trim()).filter(Boolean)
      : channelsArg.split(',').map((c) => c.trim()).filter(Boolean);
    if (!list.length) {
      console.error('kanal listesi bos: settings.ytSourceChannels');
      process.exit(1);
    }
    // gunluk karisim: her gun listeden rastgele N kanal (settings.ytDaily.mix)
    const wantMix = channelsArg === 'auto' && !!(st.ytDaily && st.ytDaily.mix);
    if (wantMix && list.length > 1) {
      const perRun = Math.max(1, Number(arg('per-run', (st.ytDaily && st.ytDaily.channelsPerRun) || list.length)) || list.length);
      list = mixChannels(list, perRun);
      mix = true;
      console.log(`gunluk karisim (${list.length}/${(st.ytSourceChannels || []).length} kanal): ${list.join(', ')}`);
    }
  } else if (!videoArg && !channelArg) {
    console.error('Kullanim: node bin/ytclips.js --channel="@handle" [--count=3] | --channels=auto | --videos=ID1,ID2');
    process.exit(1);
  }

  const targets = videosArg
    ? list.map((v) => ({ videoArg: v, channelArg }))
    : list.length ? list.map((c) => ({ channelArg: c })) : [{ channelArg, videoArg }];
  const counts = mix ? distributeCount(count, targets.length) : targets.map(() => count);
  let total = 0;
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    try {
      const r = await runOne({ ...base, ...t, count: counts[i] });
      total += Number(r.made || 0);
    } catch (e) {
      console.error(`❌ ${t.channelArg || t.videoArg}: ${e.message}`);
      log('ytsource', `HATA ${t.channelArg || t.videoArg}: ${e.message}`);
    }
    if (targets.length > 1) await new Promise((r) => setTimeout(r, 3000));
  }
  console.log(`bitti: ${total} klip -> onay kuyrugu | kuyruk ${q.stats ? JSON.stringify(q.stats()) : ''}`);
}

if (require.main === module) {
  main().catch((e) => { console.error('HATA:', e.message); process.exit(1); });
}

module.exports = { pickVideo, mixChannels, distributeCount, autoWindow };
