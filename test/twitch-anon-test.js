'use strict';
// Halka acik Twitch Client-ID'leri Helix/GQL'de calisiyor mu? (empirik kanit)
const IDS = [
  ['yt-dlp', 'ue6666qo983tsx6so1t0vnawi233wa'],
  ['web-player', 'kimne7ffwoag0cj2jnof692m'],
];

async function helix(tag, id) {
  try {
    const r = await fetch('https://api.twitch.tv/helix/streams?first=2', {
      headers: { 'Client-ID': id },
      signal: AbortSignal.timeout(15000),
    });
    const t = await r.text();
    return `HELIX  [${tag}] cid=${id.slice(0, 10)}... -> HTTP ${r.status} | ${t.slice(0, 140)}`;
  } catch (e) { return `HELIX  [${tag}] HATA ${e.message}`; }
}

async function gql(tag, id) {
  const body = [{
    operationName: 'StreamMetadata',
    variables: { channelLogin: 'twitch', includeIsDJ: true },
    extensions: { persistedQuery: { version: 1, sha256Hash: 'ad022ca32220d5523d03a23cbcb5beaa1e0999889c1f8f78f9f2520dafb5cae6' } },
  }];
  try {
    const r = await fetch('https://gql.twitch.tv/gql', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8', 'Client-ID': id },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const t = await r.text();
    let extra = '';
    try {
      const j = JSON.parse(t);
      const u = j && j[0] && j[0].data && j[0].data.user;
      if (u) extra = ` | user.id=${u.id} live=${!!u.stream} title=${JSON.stringify((u.stream && u.stream.title) || u.broadcastSettings && u.broadcastSettings.title || '').slice(0, 60)}`;
      else extra = ` | ${t.slice(0, 140)}`;
    } catch (_) { extra = ` | ${t.slice(0, 140)}`; }
    return `GQL    [${tag}] cid=${id.slice(0, 10)}... -> HTTP ${r.status}${extra}`;
  } catch (e) { return `GQL    [${tag}] HATA ${e.message}`; }
}

// Helix: authorization olmadan + bozuk bearer ile hata mesaji karsilastirmasi
async function helixBadBearer(tag, id) {
  const r = await fetch('https://api.twitch.tv/helix/streams?first=1', {
    headers: { 'Client-ID': id, Authorization: 'Bearer xxx' },
    signal: AbortSignal.timeout(15000),
  }).catch((e) => ({ status: 'ERR', text: async () => e.message }));
  const t = await r.text ? await r.text() : '';
  return `HELIX+BOZUK-BEARER [${tag}] -> HTTP ${r.status} | ${t.slice(0, 140)}`;
}

(async () => {
  for (const [tag, id] of IDS) {
    console.log(await helix(tag, id));
    console.log(await gql(tag, id));
    console.log('');
  }
  console.log(await helixBadBearer('yt-dlp', IDS[0][1]));
  process.exit(0);
})();
