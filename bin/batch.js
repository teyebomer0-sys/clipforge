#!/usr/bin/env node
'use strict';
// bin/batch.js - MOTOR 2'yi bir kez calistir (Task Scheduler 3x/gun + 30 dk'da bir --quick)
// kullanim: node bin/batch.js [--demo] [--skip-approval] [--quick] [--max N]
const fs = require('fs');
const path = require('path');
const { loadEnv, settings, DATA, ensureDirs } = require('../src/lib/util');
const { runBatch, runDemoBatch } = require('../src/batch');

const args = process.argv.slice(2);
const opts = { skipApproval: args.includes('--skip-approval') };

loadEnv();
ensureDirs();
const st = settings();

if (args.includes('--quick')) {
  // hizli serit: sadece son `candidateTtlMin` dakikada yakalanmis adaylar
  opts.maxClips = Number(st.quickBatchMax || 3);
  opts.freshMin = Number(st.candidateTtlMin || 120);
}
const mi = args.indexOf('--max');
if (mi !== -1 && args[mi + 1]) opts.maxClips = Number(args[mi + 1]) || opts.maxClips;

// --- eszamanli batch kilidi (30 dk'lik serit ile gunluk batch cakismasin) ---
const lockFile = path.join(DATA, 'batch.lock');
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (_) { return false; }
}
function acquireLock() {
  try {
    const pid = parseInt(fs.readFileSync(lockFile, 'utf8'), 10);
    if (pid && pid !== process.pid && alive(pid)) return false;
  } catch (_) {}
  try { fs.writeFileSync(lockFile, String(process.pid), 'utf8'); } catch (_) {}
  return true;
}
function releaseLock() {
  try {
    if (parseInt(fs.readFileSync(lockFile, 'utf8'), 10) === process.pid) fs.unlinkSync(lockFile);
  } catch (_) {}
}

(async () => {
  const demo = args.includes('--demo');
  if (!demo && !acquireLock()) {
    console.log('baska bir batch hala calisiyor - bu tetik atlandi');
    process.exit(0);
  }
  try {
    const r = demo ? await runDemoBatch(opts) : await runBatch(opts);
    console.log(`\nbatch bitti: ${JSON.stringify(r.ok)}`);
    releaseLock();
    process.exit(r.ok.failed > 0 && r.ok.published === 0 && r.ok.pendingApproval === 0 ? 1 : 0);
  } catch (e) {
    releaseLock();
    console.error('BATCH HATA:', e);
    process.exit(2);
  }
})();
