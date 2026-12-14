'use strict';
/*
  feedback.js - geri besleme dongusu (Faz 3'unki asil beyni)
  - yayinlanan videolarin YouTube istatistiklerini cek
  - skor/trend modu <-> gercek izlenme iliskisini analiz et
  - sonuclari data/insights.json'a yaz -> scorer/editor prompt'larina geri besle
*/
const path = require('path');
const { createQueue } = require('./lib/queue');
const { fetchVideoStats, analyzeFeedback, writeBatchReport } = require('./lib/report');
const { loadEnv, saveJson, DATA, log } = require('./lib/util');

async function runFeedback() {
  loadEnv();
  const env = process.env;
  const queue = createQueue();
  const rows = queue.feedback();
  const ids = rows.map((r) => r.video_id).filter(Boolean);
  const lines = [`FEEDBACK ${new Date().toISOString()}`, `takipteki video: ${ids.length}`];

  const stats = await fetchVideoStats(ids, env);
  for (const s of stats) queue.addFeedback(s);
  lines.push(`guncellenen: ${stats.length}`);

  const ana = analyzeFeedback(queue.feedback());
  if (ana.insight) lines.push(`INSIGHT: ${ana.insight}`);
  if (ana.modes) for (const m of ana.modes) lines.push(`  mod ${m.mode}: ort ${m.avgViews} izlenme / ${m.avgLikes} like (${m.n} video)`);

  const insights = {
    updatedAt: new Date().toISOString(),
    totalTracked: rows.length,
    updated: stats.length,
    bestModes: ana.modes || [],
    insight: ana.insight || '',
    // scorer esigi icin geri besleme onerisi
    recommendation: (ana.modes && ana.modes.length >= 2)
      ? { trendModeToPrefer: ana.modes[0].mode, trendModeToAvoid: ana.modes[ana.modes.length - 1].mode }
      : null,
  };
  saveJson(path.join(DATA, 'insights.json'), insights);
  writeBatchReport(lines);
  log('feedback', `insights guncellendi: ${rows.length} video, en iyi mod: ${insights.bestModes[0]?.mode || '-'}`);
  return insights;
}

module.exports = { runFeedback };
