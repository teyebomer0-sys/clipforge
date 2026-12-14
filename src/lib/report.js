'use strict';
/*
  report.js - islem/geri besleme raporu
  - rapor.log: her batch sonu ozet (kac aday, skor ort, kac yayin, hata)
  - feedback: yayinlanan videolarin 24s sonra izlenme/like cekimi (GROQ/GEMINI gerekmez, YouTube API)
*/
const fs = require('fs');
const path = require('path');
const { LOGS, log, nowIso } = require('./util');

function writeBatchReport(lines) {
  fs.mkdirSync(LOGS, { recursive: true });
  const header = `\n===== BATCH ${nowIso()} =====\n`;
  const body = lines.join('\n') + '\n';
  fs.appendFileSync(path.join(LOGS, 'rapor.log'), header + body, 'utf8');
  log('report', `rapor.log yazildi (${lines.length} satir)`);
  return header + body;
}

function statsLine(stats) {
  const keys = ['queued', 'clipped', 'rendered', 'published', 'error', 'approval'];
  return keys.map((k) => `${k}=${stats[k] || 0}`).join(' ');
}

// YouTube videolarindan gercek istatistik cek (feedback loop - bedava kota)
// API key yoksa InnerTube (YouTube'un kendi anahtarsiz web API'si) ile devam
async function innertubeStats(videoId) {
  const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
    body: JSON.stringify({
      context: { client: { clientName: 'WEB', clientVersion: '2.20240101.00.00', hl: 'en', gl: 'US' } },
      videoId,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`innertube ${res.status}`);
  const j = await res.json();
  const vd = j.videoDetails || {};
  const micro = j.microformat?.playerMicroformatRenderer || {};
  if (!vd.viewCount) throw new Error('viewCount yok');
  return {
    video_id: videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title: vd.title || '',
    views: parseInt(vd.viewCount || '0', 10),
    likes: parseInt(micro.likeCount || '0', 10),
  };
}

async function fetchVideoStats(videoIds, env) {
  if (!videoIds.length) return [];
  if (!env.YOUTUBE_API_KEY) {
    // anahtarsiz yol: InnerTube player (video basina 1 istek, kota ucretsiz)
    const out = [];
    for (const id of videoIds) {
      const s = await innertubeStats(id).catch((e) => { log('report', `innertube stats ${id}: ${e.message}`); return null; });
      if (s) out.push(s);
    }
    return out;
  }
  const out = [];
  for (let i = 0; i < videoIds.length; i += 50) {
    const chunk = videoIds.slice(i, i + 50);
    const url = `https://www.googleapis.com/youtube/v3/videos?part=statistics,snippet&id=${chunk.join(',')}&key=${env.YOUTUBE_API_KEY}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) { log('report', `stats ${res.status}`); break; }
    const j = await res.json();
    for (const it of j.items || []) {
      out.push({
        video_id: it.id,
        url: `https://www.youtube.com/watch?v=${it.id}`,
        title: it.snippet?.title || '',
        views: parseInt(it.statistics?.viewCount || '0', 10),
        likes: parseInt(it.statistics?.likeCount || '0', 10),
      });
    }
  }
  return out;
}

// feedback loop: hangi skor/trend modu gercekten izlenme getirdi?
function analyzeFeedback(rows) {
  if (!rows.length) return { note: 'feedback verisi yok' };
  const byMode = {};
  for (const r of rows) {
    const m = r.trend_mode || 'bilinmiyor';
    if (!byMode[m]) byMode[m] = { n: 0, views: 0, likes: 0 };
    byMode[m].n++; byMode[m].views += r.views; byMode[m].likes += r.likes;
  }
  const modes = Object.entries(byMode).map(([mode, v]) => ({
    mode, n: v.n, avgViews: Math.round(v.views / v.n), avgLikes: Math.round(v.likes / v.n),
  })).sort((a, b) => b.avgViews - a.avgViews);
  // skor -> views korelasyonu (sade yorum)
  const sorted = [...rows].sort((a, b) => (a.score || 0) - (b.score || 0));
  const q = Math.floor(sorted.length / 4);
  const lowAvg = q ? sorted.slice(0, q).reduce((s, r) => s + r.views, 0) / q : 0;
  const highAvg = q ? sorted.slice(-q).reduce((s, r) => s + r.views, 0) / q : 0;
  return {
    modes,
    insight: `Yuksek skorlu klipler ort ${Math.round(highAvg)} izlenme, dusuk skorlular ${Math.round(lowAvg)} → ${highAvg > lowAvg * 1.2 ? 'skor esigi dogrulanmistir' : 'esik ayari gozden gecirilmeli'}`,
  };
}

module.exports = { writeBatchReport, statsLine, fetchVideoStats, analyzeFeedback };
