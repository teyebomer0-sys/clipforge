#!/usr/bin/env node
'use strict';
// bin/discover.js - gunluk yayin kesfi (Twitch global 10 + TR 20 + YT live)
const { runDiscovery } = require('../src/lib/discovery');
const { loadEnv } = require('../src/lib/util');

loadEnv();
(async () => {
  const r = await runDiscovery(process.env).catch((e) => ({ merged: [], tw: { note: e.message }, yt: { note: '-' } }));
  console.log(`KANAL SAYISI: ${r.merged.length}`);
  for (const c of r.merged.slice(0, 40)) {
    console.log(`  [${c.source}] ${c.platform}:${c.login} izleyici=${c.viewers ?? '-'} permission=${c.permission}`);
  }
  console.log(`twitch: ${r.tw.note} | youtube: ${r.yt.note}`);
  console.log('streamers.json guncellendi');
  process.exit(0);
})();
