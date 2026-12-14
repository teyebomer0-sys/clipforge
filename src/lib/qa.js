'use strict';
/*
  qa.js - render sonrasi kalite kontrol
  - mekanik: sure <= 59s, 1080x1920, dosya boyutu > 0, ses var
  - vision (GEMINI_API_KEY): frame al -> "altyazi okunur mu, komik mi, uygun mu" 0-10
  - vision yoksa sadece mekanik + basit kontrol
*/
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { ffmpegPath, probe, ffprobePath } = require('./clipper');
const { log } = require('./util');

function run(cmd, args) {
  return new Promise((res, rej) => {
    execFile(cmd, args, { windowsHide: true, timeout: 120000 }, (e, o, s) =>
      e ? rej(new Error(`${e.message} | ${String(s).slice(-300)}`)) : res(String(o)));
  });
}

async function grabFrames(file, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const p = await probe(file);
  const stamps = [0.5, p.duration / 2, Math.max(0.5, p.duration - 0.5)];
  const frames = [];
  for (let i = 0; i < stamps.length; i++) {
    const f = path.join(outDir, `f${i}.jpg`);
    await run(ffmpegPath(), ['-y', '-loglevel', 'error', '-ss', stamps[i].toFixed(2), '-i', file, '-frames:v', '1', '-q:v', '4', f]);
    if (fs.existsSync(f)) frames.push(f);
  }
  return frames;
}

async function hasAudio(file) {
  try {
    const o = await run(ffprobePath(), ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file]);
    return o.trim().length > 0;
  } catch (_) { return false; }
}

function mechanicalQa(file) {
  const issues = [];
  return probe(file).then(async (p) => {
    if (!fs.existsSync(file) || p.size < 10000) issues.push('dosya cok kucuk/eksik');
    if (p.duration > 59.6) issues.push(`sure asildi: ${p.duration.toFixed(1)}s > 59s`);
    if (p.duration < 3) issues.push(`cok kisa: ${p.duration.toFixed(1)}s`);
    const audio = await hasAudio(file);
    if (!audio) issues.push('ses yok');
    // resolution
    let wh = '';
    try {
      const o = await run(ffprobePath(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]);
      wh = o.trim();
    } catch (_) {}
    if (wh && wh !== '1080,1920') issues.push(`boyut ${wh} != 1080,1920`);
    return { issues, ok: issues.length === 0, probe: p, hasAudio: audio, wh };
  });
}

// Gemini free vision kontrolu
async function geminiVision({ frames, plan, apiKey }) {
  const imgs = frames.map((f) => ({
    inline_data: { mime_type: 'image/jpeg', data: fs.readFileSync(f).toString('base64') },
  }));
  const body = {
    contents: [{
      parts: [
        ...imgs,
        { text: 'Bu TikTok/Shorts klibi kareleri. SADECE JSON don: {"score":0-10,"caption_ok":true,"funny":true,"issue":"<=80 karakter"}. Altyazi okunur mu, dikey kadraj uygun mu, komik/guclu mu?' },
      ],
    }],
    generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
  };
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }
  );
  if (!res.ok) throw new Error(`gemini ${res.status}`);
  const j = await res.json();
  const txt = j.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
  const parsed = JSON.parse(txt);
  return {
    score: Math.max(0, Math.min(10, Number(parsed.score) || 0)),
    caption_ok: parsed.caption_ok !== false,
    funny: parsed.funny !== false,
    issue: String(parsed.issue || ''),
  };
}

// ana giris
async function runQa({ file, plan, env, minVisionScore = 6 }) {
  const mech = await mechanicalQa(file);
  const result = { ...mech, vision: null, method: 'mekanik' };
  if (!mech.ok) {
    log('qa', `FAIL ${file}: ${mech.issues.join('; ')}`);
    return result;
  }
  if (!env.GEMINI_API_KEY) {
    result.pass = true;
    result.note = 'vision yok - mekanik QA gecti';
    return result;
  }
  try {
    const frames = await grabFrames(file, path.join(path.dirname(file), 'qa'));
    result.vision = await geminiVision({ frames, plan, apiKey: env.GEMINI_API_KEY });
    result.method = 'mekanik+vision';
    result.pass = result.vision.score >= minVisionScore && result.vision.caption_ok;
    if (!result.pass) result.issues.push(`vision ${result.vision.score}/10 ${result.vision.issue}`);
    log('qa', `vision skor=${result.vision.score}/10 pass=${result.pass}`);
  } catch (e) {
    result.pass = true; // vision patlarsa mekanik yeterli - hattin onunu kesme
    result.note = `vision atlandi: ${e.message}`;
    log('qa', result.note);
  }
  return result;
}

module.exports = { runQa, mechanicalQa, grabFrames, geminiVision };
