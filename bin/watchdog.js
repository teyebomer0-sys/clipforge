#!/usr/bin/env node
'use strict';
/*
  bin/watchdog.js - her 5 dk calisir: watcher olecekse geri baslatir
  (Task Scheduler ClipFab-Watchdog gorevi bunu cagirir)
*/
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { DATA, log, ensureDirs } = require('../src/lib/util');

ensureDirs();
const pidFile = path.join(DATA, 'watcher.pid');

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (_) { return false; }
}

function startWatcher() {
  // detached child, Task Scheduler görevi bitince öldürülüyordu.
  // Daemon'u gerçek bir zamanlı görev olarak başlat -> kalıcı olur.
  try {
    execFileSync('schtasks.exe', ['/run', '/tn', 'ClipFab-Daemon'], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 15000,
    });
    return 'scheduled-task';
  } catch (_) {
    // görev yoksa eski yola düş
    const child = require('child_process').spawn(process.execPath, [path.join(__dirname, 'daemon.js')], {
      windowsHide: true,
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    return child.pid;
  }
}

let pid = 0;
try { pid = parseInt(fs.readFileSync(pidFile, 'utf8'), 10) || 0; } catch (_) {}

if (pid && alive(pid)) {
  // sorun yok - sessizce cik
  process.exit(0);
}

const newPid = startWatcher();
log('watchdog', `watcher ${pid || 'yok'} → yeniden baslatildi pid=${newPid}`);
console.log(`watchdog: watcher yeniden baslatildi (eski=${pid || 'yok'}, yeni=${newPid})`);
// pid dosyasini daemon'un kendisi yazar
setTimeout(() => process.exit(0), 1500);
