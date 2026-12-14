'use strict';
// Language enum degeri: TR/EN buyuk harf vs diger varyantlar
const CID = 'ue6666qo983tsx6so1t0vnawi233wa';

async function gql(label, query) {
  try {
    const r = await fetch('https://gql.twitch.tv/gql', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8', 'Client-ID': CID },
      body: JSON.stringify([{ query }]),
      signal: AbortSignal.timeout(15000),
    });
    const t = await r.text();
    const ok = t.includes('"data"') && !t.includes('"errors"');
    let detail = t.slice(0, 220);
    if (ok) {
      try {
        const j = JSON.parse(t);
        const edges = j[0].data.streams.edges;
        detail = `OK ${edges.length} kanal: ` + edges.map((e) => e.node.broadcaster.login).join(', ');
      } catch (_) {}
    }
    console.log(`[${label}] HTTP ${r.status} | ${detail}\n`);
  } catch (e) { console.log(`[${label}] HATA ${e.message}\n`); }
}

(async () => {
  for (const v of ['TR', 'tr', 'Turkish', 'turkish', 'TRK']) {
    await gql(`lang-${v}`, `{ streams(first: 5, languages: ["${v}"]) { edges { node { broadcaster { login } viewersCount } } } }`);
  }
  process.exit(0);
})();
