'use strict';
/*
  speech.js - klibin sesinden GERCEK konusma altyazisi (Whisper)
  Kural: altyazi uydurulmaz. Transkript alinamazsa altyazi hic eklenmez.
  Akis: kaynak klip -> ses cikar (m4a) -> Groq whisper-large-v3-turbo (kelime zamanli)
        -> kelimeleri cumle/nefes bazli parcalara bol -> {text,start,end}
*/
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { ffmpegPath } = require('./clipper');
const { log } = require('./util');

const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';

// klibin sesini kucuk bir m4a'ya cikar (whisper'a yollamak icin)
function extractAudio({ input, outFile, durSec }) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const args = ['-y', '-loglevel', 'error', '-i', input];
  if (Number(durSec) > 0) args.push('-t', Number(durSec).toFixed(2));
  args.push('-vn', '-ac', '1', '-ar', '16000', '-c:a', 'aac', '-b:a', '64k', outFile);
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath(), args, { windowsHide: true, timeout: 180000 }, (err, _o, stderr) => {
      if (err) reject(new Error(`ses cikarma: ${err.message} | ${String(stderr).slice(-300)}`));
      else resolve(outFile);
    });
  });
}

// Groq Whisper: kelime kelime zaman damgasi (verbose_json)
async function transcribe({ audioFile, apiKey, lang = 'tr', model }) {
  if (!apiKey) throw new Error('GROQ_API_KEY yok');
  const buf = fs.readFileSync(audioFile);
  if (!buf.length) throw new Error('ses dosyasi bos');
  const form = new FormData();
  form.append('file', new Blob([buf], { type: 'audio/mp4' }), path.basename(audioFile));
  form.append('model', model || process.env.GROQ_WHISPER_MODEL || 'whisper-large-v3-turbo');
  form.append('language', lang);
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'word');
  form.append('temperature', '0');
  const res = await fetch(GROQ_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) {
    const t = String(await res.text()).slice(0, 240);
    throw new Error(`groq whisper ${res.status}: ${t}`);
  }
  const j = await res.json();
  const words = (j.words || [])
    .map((w) => ({
      word: String(w.word || '').trim(),
      start: Number(w.start),
      end: Number(w.end),
      prob: w.probability == null ? null : Number(w.probability),
    }))
    .filter((w) => w.word && Number.isFinite(w.start) && Number.isFinite(w.end) && w.end >= w.start);
  return { text: String(j.text || ''), words, language: j.language || lang, duration: Number(j.duration) || 0 };
}

function sanitize(text) {
  return String(text)
    .replace(/[^\x20-\x7E\xC0-\u017F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// kelimeleri konusulan cumle/nefes parcalarina bol (zamanlar gercek)
function cueFromWords(words, { maxWords = 6, maxDur = 3.0, pauseGap = 0.42, minProb = 0.35 } = {}) {
  const list = (words || []).filter((w) => w.word);
  const cues = [];
  let cur = [];
  const flush = () => {
    if (!cur.length) return;
    const text = sanitize(cur.map((w) => w.word).join(' '));
    const start = cur[0].start;
    const end = cur[cur.length - 1].end;
    const low = cur.filter((w) => w.prob != null && w.prob < minProb).length;
    cur = [];
    if (!text || end - start < 0.22) return;
    if (low && low / Math.max(1, text.split(' ').length) > 0.5) return; // yaridan fazlasi guvenilmez -> at
    // bozuk/hallucine transkript korumasi (oyun diyalogu karisinca tekrar eden kelimeler cikiyor)
    const toks = text.toLowerCase().replace(/[^\p{L}\s]/gu, '').split(/\s+/).filter(Boolean);
    if (toks.length >= 4) {
      if (new Set(toks).size / toks.length < 0.55) return;
      let run = 1;
      for (let i = 1; i < toks.length; i++) {
        if (toks[i] === toks[i - 1]) { run++; if (run >= 3) return; } else run = 1;
      }
    }
    cues.push({ text, start: Number(start.toFixed(2)), end: Number(Math.max(end, start + 0.45).toFixed(2)) });
  };
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    if (cur.length) {
      const prev = cur[cur.length - 1];
      const gap = w.start - prev.end;
      const dur = w.end - cur[0].start;
      if (gap > pauseGap || cur.length >= maxWords || dur > maxDur) flush();
    }
    cur.push(w);
    if (/[.!?…:]$/.test(w.word)) flush();
  }
  flush();
  return cues;
}

module.exports = { extractAudio, transcribe, cueFromWords, sanitize, GROQ_URL };
