'use strict';
// Invidious/Piped gibi anahtarsiz YouTube API'leri live kesif veriyor mu?
async function probe(label, url) {
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(120000 - 105000),
    });
    const t = await r.text();
    let detail = `HTTP ${r.status} | ${t.slice(0, 200)}`;
    try {
      const j = JSON.parse(t);
      if (Array.isArray(j)) detail = `HTTP ${r.status} | dizi(${j.length}) ilk: ${JSON.stringify(j[0] || {}).slice(0, 180)}`;
      else if (j.error) detail = `HTTP ${r.status} | hata: ${j.error}`;
      else if (j.items) detail = `HTTP ${r.status} | items(${j.items.length}) ilk: ${JSON.stringify(j.items[0] || {}).slice(0, 180)}`;
    } catch (_) {}
    console.log(`[${label}] ${detail}\n`);
  } catch (e) { console.log(`[${label}] HATA ${e.message}\n`); }
}

(async () => {
  // yaygin public Invidious instance'lari
  await probe('inv-nadeko-search-live', 'https://inv.nadeko.net/api/v1/search?q=gaming%20live&type=live');
  await probe('inv-tokyo-search-live', 'https://invidious.nerdvpn.de/api/v1/search?q=gaming&type=live');
  // Piped
  await probe('piped-search-live', 'https://pipedapi.kavin.rocks/search?q=gaming&filter=live');
  process.exit(0);
})();
