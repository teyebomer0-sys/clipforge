#!/usr/bin/env node
'use strict';
/*
  bin/schedule.js - Windows Task Scheduler gorevlerini kurar/kaldirir
  gorevler:
    ClipFab-Daemon    : ONSTART + her acilista 7/24 gozucu (watchdog 5 dk'da bir ayaga kaldirir)
    ClipFab-Watchdog  : her 5 dk - daemon olecekse yeniden baslatir
    ClipFab-Batch-1400 / -1900 / -0000 : gunde 3 kez isleme/yayin
    ClipFab-Feedback  : her gun 12:00 - geri besleme raporu
  kullanim:
    node bin/schedule.js install        (3 saat settings.json'dan)
    node bin/schedule.js install 14:00 19:00 00:00
    node bin/schedule.js uninstall
    node bin/schedule.js status
*/
const { execFile } = require('child_process');
const path = require('path');
const { settings, loadEnv, log } = require('../src/lib/util');

const ROOT = path.join(__dirname, '..');
const NODE = process.execPath;
const SCHEDTASKS = 'C:\\Windows\\System32\\schtasks.exe';

function schtasks(args) {
  return new Promise((resolve) => {
    execFile(SCHEDTASKS, args, { windowsHide: true, shell: false }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? err.code : 0, out: String(stdout || '') + String(stderr || '') });
    });
  });
}

const TASKS = (times) => [
  // 7/24 gozucu - acilista
  { name: 'ClipFab-Daemon', args: ['/sc', 'onstart', '/tn', 'ClipFab-Daemon', '/tr', `"${NODE}" "${path.join(ROOT, 'bin', 'daemon.js')}"`, '/ru', 'SYSTEM', '/f'] },
  // watchdog - her 5 dk
  { name: 'ClipFab-Watchdog', args: ['/sc', 'minute', '/mo', '5', '/tn', 'ClipFab-Watchdog', '/tr', `"${NODE}" "${path.join(ROOT, 'bin', 'watchdog.js')}"`, '/ru', 'SYSTEM', '/f'] },
  // gunluk batch saatleri
  ...times.map((hm, i) => {
    const [h, m] = hm.split(':');
    return {
      name: `ClipFab-Batch-${hm.replace(':', '')}`,
      args: ['/sc', 'daily', '/st', `${h.padStart(2, '0')}:${m}`, '/tn', `ClipFab-Batch-${hm.replace(':', '')}`,
        '/tr', `"${NODE}" "${path.join(ROOT, 'bin', 'batch.js')}"`, '/f'],
    };
  }),
  // geri besleme - her gun 12:00
  { name: 'ClipFab-Feedback', args: ['/sc', 'daily', '/st', '12:00', '/tn', 'ClipFab-Feedback', '/tr', `"${NODE}" "${path.join(ROOT, 'bin', 'feedback.js')}"`, '/f'] },
  // hizli serit - 30 dk'da bir: sadece taze adaylari isler (yayin bitmeden klip keser)
  { name: 'ClipFab-Batch-Hizli', args: ['/sc', 'minute', '/mo', '30', '/tn', 'ClipFab-Batch-Hizli', '/tr', `"${NODE}" "${path.join(ROOT, 'bin', 'batch.js')}" --quick`, '/f'] },
  // gunluk kesif - her gun 07:30 (Helix global+TR + YT canli, anahtar gelince canlanir)
  { name: 'ClipFab-Discover', args: ['/sc', 'daily', '/st', '07:30', '/tn', 'ClipFab-Discover', '/tr', `"${NODE}" "${path.join(ROOT, 'bin', 'discover.js')}"`, '/f'] },
  // YouTube bolum hazirligi - her gun settings.ytDaily.time (yarinki bolum klipleri onceden hazir)
  { name: 'ClipFab-YtDaily', args: ['/sc', 'daily', '/st', (settings().ytDaily && settings().ytDaily.time) || '09:30', '/tn', 'ClipFab-YtDaily',
    '/tr', `"${NODE}" "${path.join(ROOT, 'bin', 'ytclips.js')}" --channels=auto --new-only --count=${(settings().ytDaily && settings().ytDaily.count) || 3} --len=${(settings().ytDaily && settings().ytDaily.lenSec) || 45}`, '/f'] },
];

async function install(times) {
  console.log(`Kuruluyor (${times.join(' / ')}${process.platform === 'win32' ? '' : ''})...`);
  for (const t of TASKS(times)) {
    await schtasks(['/delete', '/tn', t.name, '/f']);
    let r = await schtasks(['/create', ...t.args]);
    // SYSTEM yetkisi yoksa (admin olmayan oturum): /ru SYSTEM'i at, guncel kullaniciyla dene
    if (!r.ok && /denied|Access/i.test(r.out)) {
      const idxRu = t.args.indexOf('/ru');
      if (idxRu !== -1) {
        const fallback = [...t.args];
        fallback.splice(idxRu, 2); // '/ru','SYSTEM' cikar
        r = await schtasks(['/create', ...fallback]);
      }
      // hala basarisizsa (orn. onstart yine admin istiyor): watchdog 5 dk'da bir
      // daemon'u zaten ayaga kaldiriyor - gecici gunduz tetigi ile destekle
      if (!r.ok) {
        const alt = [...t.args];
        const sci = alt.indexOf('/sc');
        if (sci !== -1 && alt[sci + 1] === 'onstart') {
          alt.splice(sci, 2, '/sc', 'daily', '/st', '08:00');
          const ri = alt.indexOf('/ru');
          if (ri !== -1) alt.splice(ri, 2);
          r = await schtasks(['/create', ...alt]);
          if (r.ok) console.log(`  ⚠️ ${t.name}: onstart yetkisiz → gundelik 08:00 tetigi + watchdog 5dk destegiyle kuruldu`);
        }
      }
    }
    console.log(`  ${r.ok ? '✅' : '❌'} ${t.name}${r.ok ? '' : ' → ' + r.out.trim().slice(0, 120)}`);
  }
  // ONSTART daemon'u hemen tetikle (simdi de calissin)
  const start = await schtasks(['/run', '/tn', 'ClipFab-Daemon']);
  console.log(`  ${start.ok ? '✅' : '⚠️'} ClipFab-Daemon simdi baslatildi${start.ok ? '' : ' (el ile baslat: node bin/daemon.js)'}`);
  log('schedule', `gorevler kuruldu: ${times.join(',')}`);
}

async function uninstall() {
  for (const t of TASKS(settings().batchTimes)) {
    const r = await schtasks(['/delete', '/tn', t.name, '/f']);
    console.log(`  ${r.ok ? '🗑️' : '—'} ${t.name}${r.ok ? '' : ' (yoktu)'}`);
  }
}

async function status() {
  const times = settings().batchTimes;
  for (const t of TASKS(times)) {
    const r = await schtasks(['/query', '/tn', t.name, '/fo', 'list', '/v']);
    const next = /Next Run Time:\s*(.+)/.exec(r.out);
    const state = /Status:\s*(.+)/.exec(r.out);
    console.log(`  ${r.ok ? '✅' : '❌'} ${t.name}${state ? ' [' + state[1].trim() + ']' : ''}${next ? ' next=' + next[1].trim() : ''}`);
  }
}

(async () => {
  loadEnv();
  const [cmd, ...rest] = process.argv.slice(2);
  const st = settings();
  if (cmd === 'install') {
    const times = rest.length ? rest : st.batchTimes;
    if (!times.every((t) => /^\d{1,2}:\d{2}$/.test(t))) {
      console.error('Gecersiz saat. Orn: node bin/schedule.js install 14:00 19:00 00:00');
      process.exit(1);
    }
    await install(times);
  } else if (cmd === 'uninstall') {
    await uninstall();
  } else if (cmd === 'status') {
    await status();
  } else {
    console.log('Kullanim: node bin/schedule.js [install [HH:MM ...] | uninstall | status]');
    console.log(`Varsayilan saatler (settings.json): ${st.batchTimes.join(' / ')}`);
  }
  process.exit(0);
})();
