'use strict';
/*
  ytsource.js - YouTube kanal/VOD kaynagi -> klip adaylari
  Amac: canli yayin olmayan YouTube bolumlerinden (or. GTA 6 mission videolari)
  klip cikarmak. Sohbet verisi olmadigi icin "ses zirvesi" (RMS) kullanilir:
  yuksek sesli anlar = patlama/aksiyon anlari.

  Akis: kanal listesi (yt-dlp flat-playlist) -> audio indir -> RMS zirveleri ->
        secilen anlardan sinirli video parcalari indir -> montaj (editor v4)
*/
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { ytDlp, ffmpegPath, whichSync, probe } = require('./clipper');
const { DATA, log } = require('./util');

function runCapture(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 1024 * 1024 * 64, timeout: 600000, ...opts }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(new Error(`${path.basename(cmd)}: ${err.message}`), { stderr: String(stderr).slice(-500) }));
      else resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

function ytdlpPath() {
  const p = whichSync('yt-dlp');
  if (!p) throw new Error('yt-dlp yok (PATH)');
  return p;
}

function baseArgs() {
  const args = ['--no-playlist', '--no-warnings', '--no-update'];
  const ff = ffmpegPath();
  if (ff !== 'ffmpeg' && ff.endsWith('ffmpeg.exe')) args.push('--ffmpeg-location', path.dirname(ff));
  return args;
}

// kanal son yuklemeleri: https://www.youtube.com/@handle/videos
async function listChannelVideos({ channelUrl, limit = 8 }) {
  const url = channelUrl.replace(/\/+$/, '').endsWith('/videos') ? channelUrl : `${channelUrl.replace(/\/+$/, '')}/videos`;
  const { stdout } = await runCapture(ytdlpPath(), [...baseArgs(), '--flat-playlist', '--playlist-end', String(limit), '-J', url]);
  const j = JSON.parse(stdout);
  const entries = (j.entries || []).map((e) => ({
    id: e.id,
    title: e.title || '',
    duration: Number(e.duration) || 0,
    url: `https://www.youtube.com/watch?v=${e.id}`,
  }));
  return { channel: j.title || j.channel || channelUrl, entries };
}

// tek video bilgisi (sure basligi)
async function videoInfo(url) {
  const { stdout } = await runCapture(ytdlpPath(), [...baseArgs(), '-J', url]);
  const j = JSON.parse(stdout);
  return {
    id: j.id, title: j.title || '', duration: Number(j.duration) || 0, url,
    uploader: j.uploader || j.channel || j.uploader_id || '',
  };
}

// ses indir (analiz icin kucuk dosya)
// fromSec/toSec verilirse sadece o pencere iner (6 saatlik yayinda tum sesi cekmemek icin)
async function downloadAudio({ url, outFile, fromSec = 0, toSec = 0 }) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  if (fs.existsSync(outFile) && fs.statSync(outFile).size > 10000) return outFile;
  const args = [...baseArgs(), '-f', 'bestaudio/best', '-o', outFile, '--print', 'after_move:filepath'];
  if (Number(toSec) > Number(fromSec)) {
    args.push('--download-sections', `*${Math.floor(fromSec)}-${Math.floor(toSec)}`);
  }
  args.push(url);
  const { stdout } = await runCapture(ytdlpPath(), args);
  const printed = String(stdout).trim().split('\n').filter(Boolean).pop();
  const file = printed && fs.existsSync(printed) ? printed : outFile;
  if (!fs.existsSync(file)) throw new Error('audio indirilemedi');
  return file;
}

// RMS zirveleri: 3sn'lik pencerelerde ortalama ses seviyesi -> en yuksek anlar
async function findLoudPeaks({ audioFile, top = 4, windowSec = 3, minGapSec = 40, minRms = -24 }) {
  const rate = 48000;
  const n = Math.round(rate * windowSec);
  const filter = `asetnsamples=n=${n}:p=0,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level`;
  const { stderr } = await runCapture(ffmpegPath(), [
    '-hide_banner', '-nostats', '-i', audioFile, '-af', filter, '-f', 'null', '-',
  ]);
  const lines = stderr.split('\n');
  const rows = [];
  let t = 0;
  for (const line of lines) {
    const mT = line.match(/pts_time:([-\d.]+)/);
    if (mT) { t = parseFloat(mT[1]); continue; }
    const mR = line.match(/RMS_level=(-?[\d.]+|-inf)/);
    if (mR) {
      const v = mR[1] === '-inf' ? -120 : parseFloat(mR[1]);
      if (Number.isFinite(v)) rows.push({ t, rms: v });
    }
  }
  if (!rows.length) throw new Error('ses analizi sonuc vermedi (astats parse)');
  const loud = rows.filter((r) => r.rms >= minRms).sort((a, b) => b.rms - a.rms);
  const picked = [];
  for (const r of loud) {
    if (picked.every((p) => Math.abs(p.t - r.t) >= minGapSec)) picked.push(r);
    if (picked.length >= top) break;
  }
  if (!picked.length) {
    // hic esik ustu yoksa en yuksek 2 an (yine de klip uretilsin)
    for (const r of rows.slice().sort((a, b) => b.rms - a.rms)) {
      if (picked.every((p) => Math.abs(p.t - r.t) >= minGapSec)) picked.push(r);
      if (picked.length >= Math.min(2, top)) break;
    }
  }
  return picked.sort((a, b) => a.t - b.t);
}

// secilen andan sinirli video parcasi indir (tum videoyu cekmez)
async function downloadSection({ url, startSec, durSec, outFile }) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const s = Math.max(0, Math.floor(startSec));
  const e = Math.ceil(s + durSec);
  if (!fs.existsSync(outFile) || fs.statSync(outFile).size < 10000) {
    await runCapture(ytdlpPath(), [
      ...baseArgs(),
      '--download-sections', `*${s}-${e}`,
      '-f', 'bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]',
      '--merge-output-format', 'mp4',
      '-o', outFile, url,
    ]);
  }
  if (!fs.existsSync(outFile)) throw new Error('bolum indirilemedi');
  return outFile;
}

// ses zirvesini 70-95 arasi skora cevir
function scoreOf(rms) {
  const s = Math.round(70 + Math.max(0, Math.min(25, (rms + 24) * 2.2)));
  return Math.max(70, Math.min(95, s));
}

module.exports = {
  listChannelVideos, videoInfo, downloadAudio, findLoudPeaks, downloadSection, scoreOf, ytdlpPath,
};
