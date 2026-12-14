'use strict';
// Language enum son denemeler + tags argosu + TR yolu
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
    const hasErr = t.includes('"errors"');
    let detail = t.slice(0, 260);
    if (!hasErr) {
      try {
        const j = JSON.parse(t);
        const edges = j[0].data.streams.edges;
        detail = `OK ${edges.length}: ` + edges.map((e) => e.node.broadcaster.login).join(', ');
      } catch (_) {}
    }
    console.log(`[${label}] ${detail}\n`);
  } catch (e) { console.log(`[${label}] HATA ${e.message}\n`); }
}

(async () => {
  for (const v of ['TURKISH', 'EN', 'ENGLISH']) {
    await gql(`enum-${v}`, `{ streams(first: 3, languages: ["${v}"]) { edges { node { broadcaster { login } } } } }`);
  }
  // tags argosu var mi?
  await gql('tags-arg', `{ streams(first: 3, tags: ["Turkish"]) { edges { node { broadcaster { login } } } } }`);
  // bircok argo denemesi - hata mesaji hangi argolari kabul ettigini soyler
  await gql('bad-arg', `{ streams(first: 1, zzz: 1) { edges { node { broadcaster { login } } } } }`);
  process.exit(0);
})();
