'use strict';
// discovery GQL fallback entegrasyon testi (TWITCH_CLIENT_ID bosken calisiyor mu)
const { loadEnv } = require('../src/lib/util');
loadEnv();
const { discoverTwitch, discoverTwitchGql } = require('../src/lib/discovery');

(async () => {
  // 1) anahtar verilmeden cagri - fallback GQL'ye dusmeli
  const r1 = await discoverTwitch(process.env.TWITCH_CLIENT_ID || '');
  console.log(`discoverTwitch(bos) -> ${r1.out.length} kanal | ${r1.note}`);
  for (const c of r1.out.slice(0, 5)) {
    console.log(`  ${c.login} (id=${c.id}) izleyici=${c.viewers} oyun=${c.game} kaynak=${c.source}`);
  }
  const ok1 = r1.out.length >= 5 && r1.out.every((c) => c.id && c.login && c.source === 'auto-gql');
  console.log(`TEST1 ${ok1 ? 'PASS' : 'FAIL'} - en az 5 kanal, hepsi id/login'li ve auto-gql`);

  // 2) dogrudan GQL cagrisi
  const r2 = await discoverTwitchGql(10);
  console.log(`\ndiscoverTwitchGql(10) -> ${r2.out.length} kanal | ${r2.note}`);
  const ok2 = r2.out.length >= 5;
  console.log(`TEST2 ${ok2 ? 'PASS' : 'FAIL'} - 10 istenen, ${r2.out.length} geldi`);

  // 3) benzersiz id kontrolu (merge icin onemli)
  const ids = new Set(r1.out.map((c) => c.id));
  const ok3 = ids.size === r1.out.length;
  console.log(`TEST3 ${ok3 ? 'PASS' : 'FAIL'} - id'ler benzersiz (${ids.size}/${r1.out.length})`);

  const pass = [ok1, ok2, ok3].filter(Boolean).length;
  console.log(`\nSONUC: ${pass}/3`);
  process.exit(pass === 3 ? 0 : 1);
})();
