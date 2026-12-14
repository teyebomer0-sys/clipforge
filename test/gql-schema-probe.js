'use strict';
// GQL streams root fieldinin argolari + broadcaster id - discovery icin tam sema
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
    console.log(`[${label}] HTTP ${r.status} | ${t.slice(0, 500)}\n`);
  } catch (e) { console.log(`[${label}] HATA ${e.message}\n`); }
}

(async () => {
  // 1) tam alan seti: id (numeric broadcaster), login, viewers, game, language
  await gql('full', `{ streams(first: 3) { edges { node { id viewersCount title createdAt broadcaster { id login displayName broadcastSettings { title game } } } } } }`);

  // 2) TR dil filtresi var mi?
  await gql('lang-tr', `{ streams(first: 3, languages: ["tr"]) { edges { node { broadcaster { login } viewersCount } } } }`);

  // 3) introspection ile streams argolarini ogren (error message genelde argoyu soyler)
  await gql('args', `{ __type(name: "Query") { fields { name args { name type { name kind ofType { name } } } } } }`);

  process.exit(0);
})();
