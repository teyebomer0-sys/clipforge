'use strict';
// tags filtresi gercekten suzuyor mu? (Turkish vs English vs kontrol)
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
    let detail = t.slice(0, 200);
    try {
      const j = JSON.parse(t);
      if (j[0].data) {
        const e = j[0].data.streams.edges;
        detail = `OK(${e.length}): ` + e.map((x) => `${x.node.broadcaster.login}[${(x.node.broadcaster.broadcastSettings && x.node.broadcaster.broadcastSettings.game && x.node.broadcaster.broadcastSettings.game.name) || '-'}]`).join(', ');
      }
    } catch (_) {}
    console.log(`[${label}] ${detail}\n`);
  } catch (e) { console.log(`[${label}] HATA ${e.message}\n`); }
}

(async () => {
  const Q = (tag) => `{ streams(first: 5, tags: ["${tag}"]) { edges { node { broadcaster { login broadcastSettings { game { name } } } } } } }`;
  await tags('Turkish');
  await tags('English');
  await tags('NonexistentTagXYZ123');
  async function tags(t) { await gql(`tag-${t}`, Q(t)); }
  // kontrol: tagsiz
  await gql('no-tag', `{ streams(first: 5) { edges { node { broadcaster { login broadcastSettings { game { name } } } } } } }`);
  process.exit(0);
})();
