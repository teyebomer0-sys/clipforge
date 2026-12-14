'use strict';
// InnerTube player endpoint: video istatistikleri YOUTUBE_API_KEY'siz? (feedback raporu icin)
async function probe(videoId) {
  try {
    const r = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
      body: JSON.stringify({
        context: { client: { clientName: 'WEB', clientVersion: '2.20240101.00.00', hl: 'en', gl: 'US' } },
        videoId,
      }),
      signal: AbortSignal.timeout(12000),
    });
    const j = await r.json();
    const vd = j.videoDetails || {};
    const micro = j.microformat?.playerMicroformatRenderer || {};
    console.log(`[${videoId}] HTTP ${r.status} | baslik=${JSON.stringify(vd.title || '-').slice(0, 60)}`);
    console.log(`  viewCount=${vd.viewCount || '-'} like=${micro.likeCount ?? '-'} yayin=${micro.publishDate || '-'}`);
    const ok = !!vd.viewCount;
    console.log(`  -> viewCount ${ok ? 'VAR (feedback anahtarsiz calisir)' : 'YOK'}`);
    return ok;
  } catch (e) { console.log(`[${videoId}] HATA ${e.message}`); return false; }
}

(async () => {
  // bilinen bir video (GTA 6 trailer - cok izlenen)
  const a = await probe('QdBZY2fkU-0');
  const b = await probe('dQw4w9WgXcQ');
  console.log(`\nSONUC: ${[a, b].filter(Boolean).length}/2`);
  process.exit(0);
})();
