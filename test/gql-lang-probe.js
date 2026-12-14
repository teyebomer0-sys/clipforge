'use strict';
// GQL dil enum degerleri + duzeltilmis full sorgu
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
    console.log(`[${label}] HTTP ${r.status} | ${t.slice(0, 600)}\n`);
    return t;
  } catch (e) { console.log(`[${label}] HATA ${e.message}\n`); return ''; }
}

(async () => {
  // 1) duzeltilmis full sorgu (game alt alan)
  await gql('full', `{ streams(first: 3) { edges { node { id viewersCount title createdAt broadcaster { id login displayName broadcastSettings { title game { name } } } } } } }`);

  // 2) dil enum degerini bul: hatali degerin onerisi genelde enum'u acar
  await gql('lang-enum', `{ streams(first: 1, languages: ["Turkish"]) { edges { node { broadcaster { login } } } } }`);

  // 3) TR'ye ozel: bircok dili dene - yanlis enum hatalari enum listesini verir mi?
  const t = await gql('lang-bad', `{ streams(first: 1, languages: ["xyz"]) { edges { node { broadcaster { login } } } } }`);

  process.exit(0);
})();
