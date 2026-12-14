'use strict';
// Twitch GQL anonim: klip listesi + usher HLS m3u8 (Client-ID'siz/yt-dlp ID ile)
const CID = 'ue6666qo983tsx6so1t0vnawi233wa';

async function gql(label, body) {
  try {
    const r = await fetch('https://gql.twitch.tv/gql', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8', 'Client-ID': CID },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const t = await r.text();
    console.log(`[${label}] HTTP ${r.status} | ${t.slice(0, 400)}\n`);
    return { status: r.status, text: t };
  } catch (e) { console.log(`[${label}] HATA ${e.message}\n`); return null; }
}

async function usher(label, login) {
  try {
    const r = await fetch(`https://usher.ttvnw.net/api/channel/hls/${login}.m3u8`, {
      headers: { 'User-Agent': 'Mozilla/5.0', 'Client-ID': CID },
      signal: AbortSignal.timeout(15000),
    });
    const t = await r.text();
    const firstLine = t.split('\n').find((l) => l.includes('http')) || t.slice(0, 120);
    console.log(`[usher:${label}] HTTP ${r.status} | ilk-stream: ${firstLine.slice(0, 160)}\n`);
  } catch (e) { console.log(`[usher:${label}] HATA ${e.message}\n`); }
}

(async () => {
  // 1) kanalin en yeni klipleri (anonim) - ClipsCards__User persisted query
  await gql('clips-user', [{
    operationName: 'ClipsCards__User',
    variables: { login: 'xqc', limit: 3, order: 'CREATED_AT_DESC', filters: { isLive: false, language: '', sort: 'TRENDING' } },
    extensions: { persistedQuery: { version: 1, sha256Hash: '1cd671bfa12cec480499c087319f26d21925e9695d1f80225aae6a4354f23088' } },
  }]);

  // 2) clip video indirme icin GQL - yt-dlp'nin kullandigi videoPreview/download source
  await gql('video-clip-mock', [{ query: '{ user(login: "xqc") { id clips(first: 1) { edges { node { id url slug title viewsCount createdDate broadcaster { login } video { id duration } } } } }' }]);

  // 3) usher HLS (canli yayin m3u8) - klipper zincirinin 3. yolu
  await usher('xqc', 'xqc');

  // 4) yt-dlp'nin helix yerine kullandigi usher varyant
  try {
    const r = await fetch('https://usher.ttvnw.net/api/channel/hls/xqc.m3u8?allow_source=true&fast_bread=true&allow_audio_only=true', {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(15000),
    });
    const t = await r.text();
    console.log(`[usher-noCid] HTTP ${r.status} | uzunluk=${t.length} | ilk: ${t.split('\n')[0].slice(0, 120)}\n`);
  } catch (e) { console.log(`[usher-noCid] HATA ${e.message}\n`); }

  process.exit(0);
})();
