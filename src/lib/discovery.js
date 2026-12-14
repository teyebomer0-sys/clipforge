'use strict';
/*
  discovery.js - gunluk yayin kesfi (statik liste YOK, her gun taze)
  - Twitch Helix: global ilk 10 + TR ilk 20 (TWITCH_CLIENT_ID gerekli)
  - YouTube Live: YOUTUBE_API_KEY ile one cikan canlilar
  - Key yoksa: streamers.json'daki manuel kanallarla devam
*/
const { loadStreamers, saveJson, streamersFile, log } = require('./util');

async function helix(pathWithQuery, clientId) {
  const res = await fetch(`https://api.twitch.tv/helix${pathWithQuery}`, {
    headers: { 'Client-ID': clientId, Accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`helix ${res.status}`);
  const j = await res.json();
  return j.data || [];
}

// --- anonim GQL kesif (TWITCH_CLIENT_ID gerekmez, kanitlanmis test/gql-*) ---
// yt-dlp'nin govdeye goblegigi halka acik Client-ID (tum read-only GQL icin yeterli)
const GQL_CLIENT_ID = 'ue6666qo983tsx6so1t0vnawi233wa';

async function discoverTwitchGql(first = 20) {
  const query = `{ streams(first: ${first}) { edges { node { id viewersCount title broadcaster { id login displayName broadcastSettings { title game { name } } } } } } }`;
  const res = await fetch('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8', 'Client-ID': GQL_CLIENT_ID },
    body: JSON.stringify([{ query }]),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`gql ${res.status}`);
  const j = await res.json();
  if (j[0]?.errors) throw new Error(`gql: ${j[0].errors[0]?.message}`);
  const edges = j[0]?.data?.streams?.edges || [];
  const out = edges.map((e) => {
    const n = e.node;
    return {
      platform: 'twitch', id: n.broadcaster.id, login: n.broadcaster.login,
      display: n.broadcaster.displayName, viewers: n.viewersCount,
      game: n.broadcaster.broadcastSettings?.game?.name || '',
      permission: 'unknown', source: 'auto-gql',
    };
  });
  return { out, note: `gql=${out.length}` };
}

async function discoverTwitch(clientId) {
  const out = [];
  if (!clientId) {
    // Helix anahtari yoksa anonim GQL ile devam (kanitlanmis yol)
    try { return await discoverTwitchGql(); }
    catch (e) { return { out, note: `gql de basarisiz: ${e.message}` }; }
  }
  const global = await helix('/streams?first=10', clientId);
  for (const s of global) {
    out.push({ platform: 'twitch', id: s.user_id, login: s.user_login, display: s.user_name,
      viewers: s.viewer_count, game: s.game_name, permission: 'unknown', source: 'auto-global' });
  }
  const tr = await helix('/streams?language=tr&first=20', clientId);
  for (const s of tr) {
    if (out.some((o) => o.id === s.user_id)) continue;
    out.push({ platform: 'twitch', id: s.user_id, login: s.user_login, display: s.user_name,
      viewers: s.viewer_count, game: s.game_name, permission: 'unknown', source: 'auto-tr' });
  }
  return { out, note: `global=${global.length} tr=${tr.length}` };
}

// --- InnerTube: YouTube'un kendi anahtarsiz web API'si (YOUTUBE_API_KEY gerekmez) ---
async function discoverYouTubeInnerTube(query = 'gaming live') {
  const body = {
    context: { client: { clientName: 'WEB', clientVersion: '2.20240101.00.00', hl: 'en', gl: 'US' } },
    query,
    params: 'EgIQAQ%3D%3D', // canli yayin filtresi
  };
  const res = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`innertube ${res.status}`);
  const j = await res.json();
  const items = j.contents?.twoColumnSearchResultsRenderer?.primaryContents
    ?.sectionListRenderer?.contents?.[0]?.itemSectionRenderer?.contents || [];
  const out = [];
  for (const it of items) {
    const v = it.videoRenderer;
    if (!v) continue;
    const isLive = (v.badges || []).some((b) => b.metadataBadgeRenderer?.style === 'BADGE_STYLE_TYPE_LIVE_NOW');
    if (!isLive) continue;
    out.push({
      platform: 'youtube', id: v.ownerText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId || v.videoId,
      login: v.ownerText?.runs?.[0]?.text || '', display: v.ownerText?.runs?.[0]?.text || '',
      viewers: 0, game: v.title?.runs?.[0]?.text || '', permission: 'unknown',
      source: 'auto-innertube', videoId: v.videoId,
    });
  }
  if (!out.length) throw new Error('innertube canli sonuc yok');
  return { out, note: `innertube=${out.length}` };
}

async function discoverYouTubeLive(apiKey) {
  const out = [];
  if (!apiKey) {
    // API key yoksa InnerTube (YouTube'un kendi anahtarsiz web API'si) ile devam
    try { return await discoverYouTubeInnerTube(); }
    catch (e) { return { out, note: `innertube de basarisiz: ${e.message}` }; }
  }
  const q = encodeURIComponent('game live');
  const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&q=${q}&type=video&eventType=live&maxResults=10&relevanceLanguage=en&key=${apiKey}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) return { out, note: `yt search ${res.status}` };
  const j = await res.json();
  for (const it of j.items || []) {
    out.push({ platform: 'youtube', id: it.snippet.channelId, login: it.snippet.channelTitle,
      display: it.snippet.channelTitle, viewers: 0, game: it.snippet.title,
      permission: 'unknown', source: 'auto-ytlive', videoId: it.id.videoId });
  }
  return { out, note: `yt=${out.length}` };
}

// manuel kanallari koru, otomatik olanlarla birlestir
function merge(manual, auto) {
  const seen = new Set();
  const merged = [];
  for (const c of [...manual, ...auto]) {
    const key = `${c.platform}:${(c.login || c.id || '').toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(c);
  }
  return merged;
}

async function runDiscovery(env, opts = {}) {
  const cfg = loadStreamers();
  const { settings } = require('./util');
  const st = settings();
  const trList = (st.trChannels || []).map((s) => String(s).toLowerCase());
  // trOnly: TR odakli - elle eklenen TR kanallari korunur, otomatik kesif sadece TR listesine girer
  const manual = (cfg.channels || []).filter((c) => {
    if (c.platform === 'youtube' && !c.manual) return false;
    if (st.trOnly && c.platform === 'twitch') return trList.includes(String(c.login || '').toLowerCase());
    return true;
  });
  let tw = { out: [], note: 'atlandi' }, yt = { out: [], note: 'atlandi' };
  if (!opts.skipTwitch) tw = await discoverTwitch(env.TWITCH_CLIENT_ID).catch((e) => ({ out: [], note: `hata ${e.message}` }));
  if (!opts.skipYoutube) yt = await discoverYouTubeLive(env.YOUTUBE_API_KEY).catch((e) => ({ out: [], note: `hata ${e.message}` }));
  if (st.trOnly) {
    tw = { out: tw.out.filter((c) => trList.includes(String(c.login || '').toLowerCase())), note: tw.note };
    yt = { out: yt.out.filter((c) => trList.includes(String(c.login || '').toLowerCase())), note: yt.note };
  }
  const merged = merge(manual, [...tw.out, ...yt.out]);
  const file = streamersFile();
  saveJson(file, {
    updatedAt: new Date().toISOString(),
    note: `twitch[${tw.note}] youtube[${yt.note}]`,
    channels: merged,
  });
  log('discovery', `kesif: ${merged.length} kanal (${tw.note} / ${yt.note})`);
  return { merged, tw, yt };
}

module.exports = { runDiscovery, discoverTwitch, discoverTwitchGql, discoverYouTubeLive, discoverYouTubeInnerTube, merge };
