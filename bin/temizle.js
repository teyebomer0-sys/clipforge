#!/usr/bin/env node
'use strict';
/*
  bin/temizle.js - kuyrugu ve onay kuyrugunu bosalt (yayinlananlar korunur)
  Kullanim:
    node bin/temizle.js            -> kuyruk + onay bekleyenler silinir
    node bin/temizle.js --dry      -> sadece ne silinecegini yazar
  Korunanlar: published satirlar, feedback gecmisi, onay gecmisi (history)
*/
const fs = require('fs');
const path = require('path');
const { createQueue } = require('../src/lib/queue');
const { loadEnv, settings, ensureDirs, DATA, log, nowIso } = require('../src/lib/util');

const KEEP = new Set(['published']);
const dry = process.argv.includes('--dry');

function insideData(p) {
  try {
    const root = path.resolve(DATA) + path.sep;
    return path.resolve(p).startsWith(root);
  } catch (_) { return false; }
}

function dropMedia(row) {
  for (const f of [row.clip_path, row.output_path].filter(Boolean).filter(insideData)) {
    try { fs.rmSync(f, { force: true }); } catch (_) {}
  }
  if (row.id) {
    try {
      const dir = path.join(DATA, 'clips', String(row.id));
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {}
  }
}

function main() {
  loadEnv();
  ensureDirs();
  const st = settings();
  const q = createQueue();
  const rows = q.all();
  const doomed = rows.filter((r) => !KEEP.has(r.status));
  console.log(`kuyruk: ${rows.length} satir | silinecek: ${doomed.length} | korunacak (yayinda): ${rows.length - doomed.length}`);

  // 1) onay bekleyenler: arsive al, pending'i bosalt
  const file = path.join(DATA, 'approvals.json');
  let a = { pending: [], history: [] };
  try { a = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
  const pending = Array.isArray(a.pending) ? a.pending : [];
  console.log(`onay bekleyen: ${pending.length}`);
  if (!dry) {
    if (pending.length) {
      const archive = path.join(DATA, `approvals-arsiv-${nowIso().slice(0, 10)}.json`);
      fs.writeFileSync(archive, JSON.stringify({ archivedAt: nowIso(), count: pending.length, pending }, null, 2), 'utf8');
      console.log(`arsiv: ${path.basename(archive)}`);
    }
    a.pending = [];
    fs.writeFileSync(file, JSON.stringify(a, null, 2), 'utf8');
  }

  // 2) medya + DB satirlari
  if (!dry) {
    for (const r of doomed) dropMedia(r);
    q.db.exec("DELETE FROM candidates WHERE status <> 'published'");
  }

  // 3) yetim klip klasorleri (DB'de satiri kalmayan)
  const liveIds = new Set(q.all().map((r) => String(r.id)));
  const clipsDir = path.join(DATA, 'clips');
  let orphans = 0;
  if (fs.existsSync(clipsDir)) {
    for (const name of fs.readdirSync(clipsDir)) {
      if (liveIds.has(name)) continue;
      orphans++;
      if (!dry) { try { fs.rmSync(path.join(clipsDir, name), { recursive: true, force: true }); } catch (_) {} }
    }
  }
  console.log(`yetim klip klasoru: ${orphans}`);

  // 4) data/out artiklari (png/jpg onizlemeler, selftest dosyalari haric tutulmaz)
  const outDir = path.join(DATA, 'out');
  let outs = 0;
  if (fs.existsSync(outDir)) {
    for (const name of fs.readdirSync(outDir)) {
      if (/^selftest-/.test(name)) continue;
      outs++;
      if (!dry) { try { fs.rmSync(path.join(outDir, name), { recursive: true, force: true }); } catch (_) {} }
    }
  }
  console.log(`out temizligi: ${outs} dosya`);

  if (!dry) {
    q.event('reset', `kuyruk bosaltildi: ${doomed.length} aday, ${pending.length} onay (TR odakli mod)`);
    log('panel', `temizlik: ${doomed.length} aday + ${pending.length} onay silindi, TR odakli=${st.trOnly}`);
  }
  console.log(dry ? 'DRY: hicbir sey silinmedi' : `bitti | kuyruk son: ${JSON.stringify(q.stats())}`);
}

main();
