'use strict';
// Anonim Twitch GQL ile kesfetme mumkun mu? (raw query + bilinen root field'lar)
const CID = 'ue6666qo983tsx6so1t0vnawi233wa';

async function gqlRaw(label, query) {
  try {
    const r = await fetch('https://gql.twitch.tv/gql', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8', 'Client-ID': CID },
      body: JSON.stringify([{ query }]),
      signal: AbortSignal.timeout(15000),
    });
    const t = await r.text();
    console.log(`[${label}] HTTP ${r.status} | ${t.slice(0, 260)}\n`);
  } catch (e) { console.log(`[${label}] HATA ${e.message}\n`); }
}

(async () => {
  // 1) site geneli en izlenen yayinlar (kesfedilmis istenen sey)
  await gqlRaw('streams-root', `{ streams(first: 5) { edges { node { title viewersCount broadcaster { login } } } } }`);
  // 2) search ile yayin arama
  await gqlRaw('searchForStreams', `{ searchForStreams(query: "just chatting", first: 3) { edges { node { broadcaster { login } viewersCount } } } }`);
  // 3) tek kanal durumu (channel root field - IRC disi dogrulama icin)
  await gqlRaw('channel-root', `{ channel(name: "ibai") { id name stream { viewersCount title } } }`);
  // 4) oyun bazli dizin
  await gqlRaw('game-root', `{ game(name: "Just Chatting") { id name streams(first: 3) { edges { node { broadcaster { login } viewersCount } } } } }`);
  process.exit(0);
})();
