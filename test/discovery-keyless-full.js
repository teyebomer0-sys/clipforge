'use strict';
// TAM KESIF - hic anahtar vermeden (boş .env gibi) Twitch + YouTube
const { loadEnv } = require('../src/lib/util');
loadEnv();
// anahtarlari bilerek bosalt - "kullanici hicbir sey girmemis" senaryosu
delete process.env.TWITCH_CLIENT_ID;
delete process.env.YOUTUBE_API_KEY;
const { runDiscovery } = require('../src/lib/discovery');

(async () => {
  const r = await runDiscovery(process.env);
  const tw = r.merged.filter((c) => c.platform === 'twitch');
  const yt = r.merged.filter((c) => c.platform === 'youtube');
  console.log(`\nTOPLAM: ${r.merged.length} kanal (twitch=${tw.length} youtube=${yt.length})`);
  console.log(`not: ${r.tw.note} / ${r.yt.note}`);
  for (const c of r.merged.slice(0, 8)) console.log(`  [${c.source}] ${c.platform}:${c.login} ${c.viewers ?? '-'} ${c.game || ''}`);

  const ok = tw.length >= 10; // en azindan Twitch anihtarssiz dolmali
  console.log(`\nTEST ${ok ? 'PASS' : 'FAIL'} - anahtarsiz kesif ${tw.length} twitch kanali getirdi`);
  console.log(yt.length ? `  bonus: ${yt.length} YouTube kanali (innertube)` : '  youtube: 0 (innertube sonuc vermedi)');
  process.exit(ok ? 0 : 1);
})();
