#!/usr/bin/env node
'use strict';
// bin/daemon.js - MOTOR 1'i 7/24 baslat (watchdog PID dosyasi birakir)
const path = require('path');
const fs = require('fs');
const { Watcher } = require('../src/lib/watcher');
const { createQueue } = require('../src/lib/queue');
const { loadEnv, ensureDirs, log, DATA } = require('../src/lib/util');

loadEnv();
ensureDirs();

const pidFile = path.join(DATA, 'watcher.pid');
fs.writeFileSync(pidFile, String(process.pid), 'utf8');

const queue = createQueue();
const watcher = new Watcher({ env: process.env, queue });

watcher.on('candidate', (c) => console.log(`🎯 ADAY: ${c.key} skor=${c.score} - ${c.reason}`));

watcher.start();
log('daemon', `watcher pid=${process.pid} basladi`);

function shutdown(sig) {
  console.log(`\n${sig} alindi, watcher duruluyor...`);
  watcher.stop();
  try { fs.unlinkSync(pidFile); } catch (_) {}
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// saatlik durum ciktisi (log'a dusmez, konsola)
setInterval(() => {
  console.log(`[durum] ${new Date().toISOString()} istatistik=${JSON.stringify(watcher.stats)} kuyruk=${JSON.stringify(queue.stats())}`);
}, 60 * 60 * 1000);
