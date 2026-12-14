'use strict';
/*
  quota.js - gunluk YouTube yukleme kotasi sayaci
  YouTube Data API: videos.insert = 1600 birim, ucretsiz gunluk kota 10.000 birim
  => gunde en fazla ~6 yukleme. Sayac data/quota.json'da gun bazinda tutulur.
*/
const path = require('path');
const { DATA, loadJson, saveJson } = require('./util');

const DEFAULT_LIMIT = 5;

function file() { return path.join(DATA, 'quota.json'); }
function today() { return new Date().toISOString().slice(0, 10); }
function read() {
  const j = loadJson(file(), {});
  return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
}

function limitOf(settings) {
  const v = Number((settings || {}).dailyUploadLimit);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_LIMIT;
}

// { date, used, limit, remaining, ok }
function status(settings) {
  const d = today();
  const limit = limitOf(settings);
  const used = Number(read()[d] || 0);
  return { date: d, used, limit, remaining: Math.max(0, limit - used), ok: used < limit };
}

function canUpload(settings) { return status(settings).ok; }

// basarili yuklemeden SONRA cagrilir
function consume(settings) {
  const j = read();
  const d = today();
  j[d] = Number(j[d] || 0) + 1;
  // eski gun kayitlarini buda (son 14 gun kalsin)
  const days = Object.keys(j).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort();
  while (days.length > 14) delete j[days.shift()];
  saveJson(file(), j);
  return status(settings);
}

module.exports = { status, canUpload, consume, file, today, DEFAULT_LIMIT };
