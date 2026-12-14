'use strict';
/*
  clipper.js - klip kaynagi indirme/sarma
  zincir (sirayla dener, hepsi ucretsiz):
  1) Twitch Helix clip API  -> TWITCH_CLIENT_ID + OAuth (user token) VARSA
  2) yt-dlp                 -> sistemde kuruluysa VOD/canli HLS
  3) HLS direkt sarma        -> ffmpeg ile yayinin m3u8'inden pencere
  4) manuel                 -> hata mesaji ile kuyrukta kalir
*/
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { DATA, log } = require('./util');

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, ...opts, timeout: 600000 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr: String(stderr).slice(-800) }));
      else resolve(String(stdout));
    });
  });
}

function whichSync(name) {
  const paths = (process.env.PATH || '').split(path.delimiter);
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of paths) {
    for (const ext of exts) {
      const p = path.join(dir, name + ext.toLowerCase());
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

function ffmpegPath() {
  // once gta6-kit'te paketli ffmpeg, sonra PATH
  const kit = path.join(os.homedir(), 'Desktop', 'New folder', 'deneme', 'gta6-kit', 'tools');
  try {
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { const r = walk(p); if (r) return r; }
        else if (e.name === 'ffmpeg.exe') return p;
      }
      return null;
    };
    const hit = fs.existsSync(kit) ? walk(kit) : null;
    if (hit) return hit;
  } catch (_) {}
  return whichSync('ffmpeg') || 'ffmpeg';
}

function ffprobePath() {
  const ff = ffmpegPath();
  if (ff !== 'ffmpeg' && ff.endsWith('ffmpeg.exe')) return ff.replace('ffmpeg.exe', 'ffprobe.exe');
  return whichSync('ffprobe') || 'ffprobe';
}

async function probe(file) {
  const out = await run(ffprobePath(), [
    '-v', 'error', '-show_entries', 'format=duration,size', '-of', 'json', file,
  ]);
  const j = JSON.parse(out);
  return { duration: parseFloat(j.format?.duration) || 0, size: parseInt(j.format?.size || '0', 10) };
}

// --- HLS yayindan pencere sarma (bedava, anahtarsiz; VOD yokken tek yol) ---
async function captureHls({ m3u8Url, startSec, durSec, outFile }) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const args = [
    '-y', '-loglevel', 'error',
    '-headers', 'User-Agent: Mozilla/5.0\r\n',
    '-ss', String(Math.max(0, startSec)),
    '-i', m3u8Url,
    '-t', String(durSec),
    '-c', 'copy', '-movflags', '+faststart',
    outFile,
  ];
  await run(ffmpegPath(), args);
  return outFile;
}

// --- yt-dlp varsa indir (canli/sections destekli, gercek ffmpeg ile) ---
async function ytDlp({ url, outFile, durSec }) {
  const ytdlp = whichSync('yt-dlp');
  if (!ytdlp) throw new Error('yt-dlp yok');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const args = [];
  // PATH'te sahte/eski ffmpeg varsa gercegi ver (yoksa --download-sections patlar)
  const ff = ffmpegPath();
  if (ff !== 'ffmpeg' && ff.endsWith('ffmpeg.exe')) args.push('--ffmpeg-location', path.dirname(ff));
  // canli/VOD'da sinirli parca al - sonsuz canli indirmeyi onler
  if (durSec) args.push('--download-sections', `*0-${Math.ceil(durSec)}`);
  args.push('-f', 'bv*+ba/b', '-o', outFile, '--no-playlist', url);
  await run(ytdlp, args);
  if (!fs.existsSync(outFile)) throw new Error('yt-dlp cikti uretmedi');
  return outFile;
}

// --- Twitch Helix clip (client id + app token gerekiyorsa atla) ---
async function helixClip({ channelId, startedAtMs, durationSec, clientId, accessToken, outFile }) {
  if (!clientId || !accessToken) throw new Error('helix clip: TWITCH_CLIENT_ID/user token yok');
  const started = new Date(startedAtMs).toISOString();
  const u = new URL('https://api.twitch.tv/helix/clips');
  u.searchParams.set('broadcaster_id', channelId);
  u.searchParams.set('started_at', started);
  u.searchParams.set('length', String(Math.min(60, durationSec)));
  const res = await fetch(u, {
    headers: { 'Client-ID': clientId, Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`helix clips ${res.status}`);
  const j = await res.json();
  const clip = (j.data || [])[0];
  if (!clip) throw new Error('clip olusturulamadi');
  const dl = await fetch(clip.url.replace('/clip/', '/api/v2/clips/').concat('?signed=true'), { redirect: 'follow' });
  // basit yol: thumbnail yerine embed url'den mp4 dene
  const mp4 = `${clip.thumbnail_url?.replace(/-preview-.*\.jpg/, '.mp4') || ''}`;
  const res2 = await fetch(mp4 || clip.url, { redirect: 'follow' });
  if (!res2.ok) throw new Error('clip indirilemedi');
  const buf = Buffer.from(await res2.arrayBuffer());
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, buf);
  return outFile;
}

// ana giris: aday icin klip dosyasi uret
async function captureCandidate(cand, opts = {}) {
  const clipDir = path.join(DATA, 'clips', cand.id);
  fs.mkdirSync(clipDir, { recursive: true });
  const outFile = path.join(clipDir, 'source.mp4');
  const pad = opts.clipPadSec || 10;
  const max = opts.clipMaxSec || 59;
  const dur = Math.min(max, opts.durSec || 30);
  const startSec = Math.max(0, (opts.leadSec != null ? opts.leadSec : 20));
  const attempts = [];

  // twitch adayinda izleme adresini otomatik turet (DB'de watchUrl saklanmaz)
  const watchUrl = opts.watchUrl
    || (cand.platform === 'twitch' && cand.channel ? `https://www.twitch.tv/${cand.channel}` : null);

  // 1) manuel verilmis HLS kaynagi
  if (opts.m3u8Url) {
    try {
      await captureHls({ m3u8Url: opts.m3u8Url, startSec, durSec: dur + pad, outFile });
      const p = await probe(outFile);
      log('clipper', `${cand.id} HLS yakalama OK ${p.duration.toFixed(1)}s`);
      return { file: outFile, method: 'hls', probe: p };
    } catch (e) { attempts.push(`hls: ${e.message}`); }
  }
  // 2) yt-dlp (canli yayindan sinirli parca - anahtarsiz)
  if (watchUrl) {
    try {
      await ytDlp({ url: watchUrl, outFile, durSec: dur + pad });
      const p = await probe(outFile);
      log('clipper', `${cand.id} yt-dlp OK ${p.duration.toFixed(1)}s`);
      return { file: outFile, method: 'yt-dlp', probe: p };
    } catch (e) { attempts.push(`yt-dlp: ${e.message}`); }
  }
  // 3) helix clip
  if (opts.channelId && opts.startedAtMs) {
    try {
      await helixClip({
        channelId: opts.channelId, startedAtMs: opts.startedAtMs,
        durationSec: dur, clientId: opts.clientId, accessToken: opts.accessToken, outFile,
      });
      const p = await probe(outFile);
      return { file: outFile, method: 'helix-clip', probe: p };
    } catch (e) { attempts.push(`helix: ${e.message}`); }
  }
  return { file: null, method: 'manual', error: attempts.join(' | ') || 'kaynak yok (m3u8/watchUrl/channelId verilmedi)' };
}

module.exports = { captureCandidate, captureHls, ytDlp, helixClip, probe, ffmpegPath, ffprobePath, whichSync };
