'use strict';
// InnerTube: YouTube'un kendi anahtarsiz web API'si - canli arama YOUTUBE_API_KEY'siz?
async function probe(label, body) {
  try {
    const r = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const t = await r.text();
    let detail = `HTTP ${r.status} | ${t.slice(0, 150)}`;
    try {
      const j = JSON.parse(t);
      const items = j.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents?.[0]?.itemSectionRenderer?.contents || [];
      const vids = items.map((i) => i.videoRenderer).filter(Boolean);
      const live = vids.filter((v) => v.badges?.some((b) => b.metadataBadgeRenderer?.style === 'BADGE_STYLE_TYPE_LIVE_NOW'));
      detail = `HTTP ${r.status} | video=${vids.length} LIVE_NOW=${live.length} | ornek: ${live.slice(0, 3).map((v) => v.title?.runs?.[0]?.text).join(' / ') || vids[0]?.title?.runs?.[0]?.text || '-'}`;
    } catch (_) {}
    console.log(`[${label}] ${detail}\n`);
  } catch (e) { console.log(`[${label}] HATA ${e.message}\n`); }
}

(async () => {
  const ctx = { client: { clientName: 'WEB', clientVersion: '2.20240101.00.00', hl: 'en', gl: 'US' } };
  // 1) anahtarsiz web client ile canli arama
  await probe('web-live-search', { context: ctx, query: 'gaming live', params: 'EgIQAQ%3D%3D' }); // live filter param
  // 2) alternative: category filter live
  await probe('web-live-2', { context: ctx, query: 'just chatting live', params: 'CAISAhAB' });
  process.exit(0);
})();
