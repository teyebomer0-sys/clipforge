'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..', '..');
const DATA = path.join(ROOT, 'data');
const LOGS = path.join(DATA, 'logs');

function ensureDirs() {
  for (const d of [DATA, LOGS, path.join(DATA, 'clips'), path.join(DATA, 'out')]) {
    fs.mkdirSync(d, { recursive: true });
  }
}

function loadJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return fallback; }
}

function saveJson(p, obj) {
  ensureDirs();
  fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
}

// .env yukleyici (KEY=VALUE, # yorum, bosluklari temizler)
function loadEnv() {
  const p = path.join(ROOT, '.env');
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && m[2] !== '' && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

function settings() {
  return loadJson(path.join(ROOT, 'config', 'settings.json'), {});
}

function streamersFile() {
  return path.join(DATA, 'streamers.json');
}

function loadStreamers() {
  return loadJson(streamersFile(), { channels: [] });
}

function log(name, msg) {
  ensureDirs();
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  fs.appendFileSync(path.join(LOGS, `${name}.log`), line, 'utf8');
  if (process.env.CLIP_VERBOSE) console.log(`[${name}]`, msg);
}

function id() {
  return crypto.randomBytes(8).toString('hex');
}

function nowIso() { return new Date().toISOString(); }

// HH:MM -> dakika (gunluk zamanlama icin)
function hmToMinutes(hm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm).trim());
  if (!m) return null;
  const h = parseInt(m[1], 10), mi = parseInt(m[2], 10);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

module.exports = { ROOT, DATA, LOGS, ensureDirs, loadJson, saveJson, loadEnv, settings, streamersFile, loadStreamers, log, id, nowIso, hmToMinutes };
