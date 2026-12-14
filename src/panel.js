'use strict';
/*
  panel.js - yerel operator paneli (tamamen ucretsiz, tek dosya HTTP)
  Modern dashboard:
  - KPI kartlari + son 12 saatlik aday aktivite grafigi + durum donut'u
  - onay kuyrugu: Yayinla / Reddet (basarisiz yayinda onay geri gelir)
  - genis aday tablosu: anlik arama + durum cipleri + satir aksiyonlari
  - montaj: her satirda trend modu secip yeniden montajlayabilme
  - kota gostergesi, hata tekrar deneme, suresi gecen temizligi, retention, onay senkronu
  - /api/stats: 10 sn'de bir KPI'lari canli guncelleyen kucuk JSON + sayac animasyonu
  PIN YOK (operator tek basina kullanir), sadece localhost'a bagli
*/
const http = require('http');
const fs = require('fs');
const path = require('path');
const { createQueue } = require('./lib/queue');
const { loadApprovals, decideApproval, pushApproval, youtubeUpload } = require('./lib/publish');
const { loadEnv, settings, log, DATA } = require('./lib/util');
const quota = require('./lib/quota');
const { MODES, renderWithMode } = require('./lib/editor');

const PORT = Number(process.env.PANEL_PORT || 7311);

const STATUSES = ['queued', 'clipped', 'rendered', 'approval', 'published', 'error', 'expired', 'rejected'];

const STATUS_TR = {
  queued: 'Kuyruk', clipped: 'Kesildi', rendered: 'Montaj', approval: 'Onay',
  published: 'Yayında', error: 'Hata', expired: 'Süresi geçti', rejected: 'Red',
};

const STATUS_COLOR = {
  queued: '#7c5cff', clipped: '#22d3ee', rendered: '#3b82f6', approval: '#f5b544',
  published: '#2dd4a7', error: '#ff5d7a', expired: '#8b5cf6', rejected: '#64748b',
};

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function fmt(ts) {
  if (!ts) return '-';
  return String(ts).slice(5, 16).replace('T', ' ');
}

function ago(ts) {
  const t = new Date(ts).getTime();
  if (!t) return '-';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (m < 1) return 'şimdi';
  if (m < 60) return `${m}dk`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}sa`;
  return `${Math.round(h / 24)}g`;
}

function lastBatchAt() {
  try { return fs.statSync(path.join(DATA, 'logs', 'rapor.log')).mtime.toISOString(); } catch (_) { return null; }
}

// --- son 12 saat: saatlik aday aktivitesi ---
function activity(rows) {
  const hours = 12;
  const buckets = Array(hours).fill(0);
  const now = Date.now();
  for (const r of rows) {
    const t = new Date(r.detected_at).getTime();
    if (!t) continue;
    const idx = hours - 1 - Math.floor((now - t) / 3600000);
    if (idx >= 0 && idx < hours) buckets[idx]++;
  }
  const max = Math.max(1, ...buckets);
  const bw = 100 / hours;
  const bars = buckets.map((v, i) => {
    const h = (v / max) * 100;
    const x = i * bw;
    return `<rect x="${(x + bw * 0.18).toFixed(2)}" y="${(100 - h).toFixed(2)}" width="${(bw * 0.64).toFixed(2)}" height="${Math.max(h, 1.2).toFixed(2)}" rx="2.2" fill="url(#g)"><title>${v} aday</title></rect>`;
  }).join('');
  const labels = [0, 3, 6, 9, 11].map((i) => {
    const d = new Date(now - (hours - 1 - i) * 3600000);
    return `<text x="${(i * bw + bw / 2).toFixed(2)}" y="99" font-size="7" fill="#5f6779" text-anchor="middle">${String(d.getHours()).padStart(2, '0')}:00</text>`;
  }).join('');
  const total = buckets.reduce((a, b) => a + b, 0);
  return `<svg viewBox="0 0 100 108" preserveAspectRatio="none" class="chart">
    <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#22d3ee"/><stop offset="100%" stop-color="#7c5cff" stop-opacity="0.35"/>
    </linearGradient></defs>
    ${bars}${labels}
  </svg><div class="chartfoot"><span>son 12 saat</span><b>${total} aday</b></div>`;
}

// --- durum donut'u (saf CSS conic-gradient) ---
function donut(stats) {
  const entries = STATUSES.map((s) => [s, Number(stats[s] || 0)]).filter(([, n]) => n > 0);
  const total = entries.reduce((a, [, n]) => a + n, 0) || 1;
  let acc = 0;
  const stops = entries.map(([s, n]) => {
    const from = (acc / total) * 360;
    acc += n;
    const to = (acc / total) * 360;
    return `${STATUS_COLOR[s]} ${from.toFixed(2)}deg ${to.toFixed(2)}deg`;
  }).join(', ');
  const legend = entries.map(([s, n]) =>
    `<li><i style="background:${STATUS_COLOR[s]}"></i>${STATUS_TR[s]}<b>${n}</b></li>`).join('');
  const ring = entries.length
    ? `background:conic-gradient(${stops})`
    : 'background:#1b1f2c';
  return `<div class="donutwrap">
    <div class="donut" style="${ring}"><div class="hole"><b>${total}</b><span>aday</span></div></div>
    <ul class="legend">${legend || '<li class="dim">kayıt yok</li>'}</ul>
  </div>`;
}

function kpi(label, value, sub, tone, live) {
  return `<div class="kpi ${tone || ''}">
    <span class="kpi-l">${label}</span>
    <b class="kpi-v" ${live ? `data-live="${live}"` : ''}>${value}</b>
    <span class="kpi-s">${sub}</span>
  </div>`;
}

function html(q, filter, msg) {
  const stats = q.stats();
  const approvals = loadApprovals();
  const st = settings();
  const qs = quota.status(st);
  const all = q.all();
  const total = all.length;
  const lastBatch = lastBatchAt();

  let rows = all;
  if (filter.status && filter.status !== 'all') rows = rows.filter((c) => c.status === filter.status);
  if (filter.q) {
    const needle = filter.q.toLowerCase();
    rows = rows.filter((c) => String(c.channel).toLowerCase().includes(needle)
      || String(c.reason || '').toLowerCase().includes(needle));
  }
  const shown = rows.slice(0, filter.n);
  const events = q.events(30);
  const fb = q.feedback().slice(0, 20);
  const modes = st.trendModes || Object.keys(MODES);

  const modeChip = (c) => (c.trend_mode && MODES[c.trend_mode]
    ? `<span class="mtag" title="${esc(MODES[c.trend_mode].label)}">${esc(c.trend_mode)}</span>`
    : '<span class="dim">-</span>');

  const row = (c) => {
    const k = `${c.channel} ${c.reason || ''} ${c.trend_mode || ''}`.toLowerCase();
    const canRemix = !!c.clip_path && ['clipped', 'rendered', 'approval'].includes(c.status);
    const actions = [];
    if (c.status === 'approval') {
      actions.push(`<form method="post" action="/approve">
        <input type="hidden" name="id" value="${c.id}">
        <button class="mini ok" name="decision" value="1" ${qs.ok ? '' : 'disabled title="Günlük kota doldu"'}>Yayınla</button>
        <button class="mini no" name="decision" value="0">Reddet</button>
      </form>`);
    }
    if (c.status === 'error') {
      actions.push(`<form method="post" action="/action">
        <input type="hidden" name="op" value="retry"><input type="hidden" name="id" value="${c.id}">
        <button class="mini">↻ Tekrar</button></form>`);
    }
    if (canRemix) {
      actions.push(`<form method="post" action="/action" class="remix">
        <input type="hidden" name="op" value="remix"><input type="hidden" name="id" value="${c.id}">
        <select name="mode" title="Montaj modu">${modes.map((m) => `<option value="${m}" ${c.trend_mode === m ? 'selected' : ''}>${m}</option>`).join('')}</select>
        <button class="mini">↻ Montaj</button></form>`);
    }
    return `<tr data-k="${esc(k)}">
      <td>
        <div class="ch"><span class="dot ${c.platform}"></span><b>${esc(c.channel)}</b></div>
        <div class="sub">${esc((c.reason || '').slice(0, 90))}</div>
      </td>
      <td><div class="score"><span style="width:${Math.min(100, Number(c.score) || 0)}%"></span></div><i>${c.score}</i></td>
      <td>${modeChip(c)}</td>
      <td><span class="pill ${c.status}"><i></i>${STATUS_TR[c.status] || c.status}</span></td>
      <td class="mono dim">${fmt(c.detected_at)}<div class="sub">${ago(c.detected_at)}</div></td>
      <td class="acts">${actions.join('')}
        ${c.published_url ? `<a class="mini link" href="${esc(c.published_url)}" target="_blank" rel="noreferrer">YouTube</a>` : ''}
        ${c.output_path ? `<a class="mini link" href="/clip?id=${c.id}" target="_blank" rel="noreferrer">İzle</a>` : ''}
      </td>
    </tr>`;
  };

  const appr = (a) => {
    const cand = q.get(a.id);
    const mode = cand && cand.trend_mode;
    return `<article class="acard">
      <div class="ahead">
        <div>
          <b>#${esc(a.channel)}</b>
          <div class="sub">${esc((a.title || '').slice(0, 70))}</div>
        </div>
        <span class="scoretag">${a.score}</span>
      </div>
      ${a.output && fs.existsSync(a.output)
        ? `<video src="/clip?id=${a.id}" controls preload="metadata"></video>`
        : '<div class="badbox">klip dosyası bulunamadı</div>'}
      <div class="sub line">${esc((a.reason || '').slice(0, 120))}</div>
      <div class="afoot">
        <form method="post" action="/approve">
          <input type="hidden" name="id" value="${a.id}">
          <button class="ok" name="decision" value="1" ${qs.ok ? '' : 'disabled title="Günlük kota doldu"'}>✅ Yayınla</button>
          <button class="no" name="decision" value="0">⛔ Reddet</button>
        </form>
        ${mode ? `<span class="mtag">${esc(mode)}</span>` : ''}
      </div>
    </article>`;
  };

  return `<!doctype html><html lang="tr"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Clip Fabrikası · Panel</title>
  <style>
    :root{--bg:#07080c;--panel:#0e1016;--panel2:#12141d;--line:#1d2130;--text:#eef1f8;--dim:#8b93a8;
      --acc:#7c5cff;--acc2:#22d3ee;--ok:#2dd4a7;--warn:#f5b544;--bad:#ff5d7a;--r:18px}
    *{box-sizing:border-box}
    html,body{margin:0}
    body{background:var(--bg);color:var(--text);font:14px/1.5 "Inter",system-ui,"Segoe UI",sans-serif;
      background-image:radial-gradient(900px 500px at 8% -10%,rgba(124,92,255,.18),transparent 60%),
        radial-gradient(800px 500px at 100% 0%,rgba(34,211,238,.12),transparent 55%);}
    a{color:#8ecae6;text-decoration:none} a:hover{text-decoration:underline}
    .shell{display:grid;grid-template-columns:224px minmax(0,1fr);gap:24px;max-width:1700px;margin:0 auto;padding:22px 24px 60px}
    /* sidebar */
    .side{position:sticky;top:22px;height:calc(100vh - 44px);display:flex;flex-direction:column;gap:18px;
      background:linear-gradient(170deg,rgba(255,255,255,.045),rgba(255,255,255,.012));
      border:1px solid var(--line);border-radius:var(--r);padding:18px 14px}
    .brand{display:flex;gap:10px;align-items:center;padding:2px 6px 10px}
    .logo{width:34px;height:34px;border-radius:11px;display:grid;place-items:center;font-size:17px;
      background:linear-gradient(135deg,var(--acc),var(--acc2));box-shadow:0 6px 20px rgba(124,92,255,.4)}
    .brand b{font-size:15px;letter-spacing:.2px}
    .brand span{display:block;font-size:10.5px;color:var(--dim);letter-spacing:.09em;text-transform:uppercase}
    .nav{display:flex;flex-direction:column;gap:3px}
    .nav a{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:9px 11px;border-radius:10px;
      color:#c7cddb;font-size:13px;font-weight:500}
    .nav a:hover{background:#171a24;text-decoration:none;color:#fff}
    .nav a b{font-size:11px;background:#1d2231;color:#9aa3b8;border-radius:20px;padding:1px 8px}
    .nav a.hot b{background:rgba(245,181,68,.16);color:var(--warn)}
    .sidefoot{margin-top:auto;font-size:11.5px;color:var(--dim);line-height:1.7;border-top:1px solid var(--line);padding-top:12px}
    .sidefoot b{color:#cdd4e3}
    /* header */
    .top{display:flex;justify-content:space-between;gap:16px;align-items:flex-end;flex-wrap:wrap;margin-bottom:18px}
    h1{font-size:23px;margin:0;letter-spacing:-.3px}
    .sub2{color:var(--dim);font-size:12.5px;margin-top:3px}
    .live{display:inline-flex;align-items:center;gap:7px;background:rgba(45,212,167,.1);color:#7df0cd;
      border:1px solid rgba(45,212,167,.28);padding:6px 12px;border-radius:20px;font-size:12px}
    .live i{width:7px;height:7px;border-radius:50%;background:var(--ok);box-shadow:0 0 0 3px rgba(45,212,167,.18)}
    /* grid + cards */
    .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:14px}
    .kpi{background:linear-gradient(165deg,rgba(255,255,255,.05),rgba(255,255,255,.015));
      border:1px solid var(--line);border-radius:14px;padding:13px 15px;position:relative;overflow:hidden}
    .kpi::after{content:"";position:absolute;inset:auto -20px -40px auto;width:90px;height:90px;border-radius:50%;
      background:radial-gradient(circle,rgba(124,92,255,.22),transparent 70%)}
    .kpi-l{font-size:11px;color:var(--dim);text-transform:uppercase;letter-spacing:.07em}
    .kpi-v{display:block;font-size:26px;line-height:1.25;margin-top:4px;font-variant-numeric:tabular-nums}
    .kpi-s{font-size:11.5px;color:var(--dim)}
    .kpi.warn .kpi-v{color:var(--warn)} .kpi.bad .kpi-v{color:var(--bad)} .kpi.okc .kpi-v{color:var(--ok)}
    .bar{height:5px;border-radius:6px;background:#1b1f2c;margin-top:8px;overflow:hidden}
    .bar i{display:block;height:100%;background:linear-gradient(90deg,var(--acc),var(--acc2));border-radius:6px}
    .row2{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(0,1fr);gap:14px;margin-bottom:8px}
    .card{background:linear-gradient(165deg,rgba(255,255,255,.04),rgba(255,255,255,.012));
      border:1px solid var(--line);border-radius:var(--r);padding:16px 18px}
    .card h3{margin:0 0 12px;font-size:12px;letter-spacing:.09em;text-transform:uppercase;color:#a9b2c6;font-weight:600}
    .chart{width:100%;height:150px;display:block}
    .chartfoot{display:flex;justify-content:space-between;font-size:11.5px;color:var(--dim);margin-top:6px}
    .chartfoot b{color:var(--text)}
    .donutwrap{display:flex;gap:16px;align-items:center;flex-wrap:wrap}
    .donut{width:126px;height:126px;border-radius:50%;display:grid;place-items:center;position:relative;flex:0 0 auto}
    .hole{width:78px;height:78px;border-radius:50%;background:#0b0d13;display:grid;place-items:center;text-align:center;line-height:1.1}
    .hole b{font-size:20px;display:block} .hole span{font-size:10px;color:var(--dim)}
    .legend{list-style:none;margin:0;padding:0;font-size:12px;flex:1;min-width:130px}
    .legend li{display:flex;align-items:center;gap:8px;padding:2.5px 0;color:#c4cad8}
    .legend i{width:8px;height:8px;border-radius:3px}
    .legend b{margin-left:auto;font-variant-numeric:tabular-nums}
    /* sections */
    h2{font-size:16px;margin:26px 0 12px;display:flex;align-items:center;gap:10px}
    h2 .cnt{font-size:11.5px;font-weight:500;color:var(--dim);background:#12151f;border:1px solid var(--line);
      padding:2px 9px;border-radius:20px}
    /* toolbar */
    .toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:14px}
    .toolbar form{display:inline-flex;gap:6px}
    button,.btn{border:0;padding:9px 14px;border-radius:10px;font-weight:600;cursor:pointer;font:inherit;font-size:12.5px;
      background:#20253311;background:#1b2030;color:#dfe4ee;border:1px solid #262c3d;display:inline-flex;align-items:center;gap:6px}
    button:hover{background:#232a3c;color:#fff}
    button:disabled{opacity:.42;cursor:not-allowed}
    .ok{background:linear-gradient(135deg,#2dd4a7,#22b58f);color:#052b20;border:0;font-weight:700}
    .ok:hover{filter:brightness(1.08);color:#052b20}
    .no{background:rgba(255,93,122,.14);color:#ff8fa3;border:1px solid rgba(255,93,122,.3)}
    .no:hover{background:rgba(255,93,122,.22);color:#ffaebb}
    .mini{padding:5px 9px;font-size:11.5px;border-radius:8px;border:1px solid #262c3d;background:#171b26;color:#cfd6e5;font-weight:600}
    .mini:hover{background:#202637;color:#fff}
    .mini.ok{background:linear-gradient(135deg,#2dd4a7,#22b58f);color:#052b20;border:0}
    .mini.no{background:rgba(255,93,122,.14);color:#ff8fa3;border-color:rgba(255,93,122,.32)}
    .mini.link{display:inline-flex;align-items:center;gap:4px;color:#9fd8ff;border-color:#233246}
    /* approval cards */
    .agrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:14px}
    .acard{background:linear-gradient(170deg,rgba(245,181,68,.07),rgba(255,255,255,.015));
      border:1px solid rgba(245,181,68,.22);border-radius:var(--r);padding:14px;display:flex;flex-direction:column;gap:10px}
    .ahead{display:flex;justify-content:space-between;gap:10px;align-items:flex-start}
    .ahead b{font-size:14.5px}
    .scoretag{background:rgba(34,211,238,.14);color:#8ce9fb;border:1px solid rgba(34,211,238,.3);
      border-radius:9px;padding:3px 10px;font-size:12.5px;font-weight:700;font-variant-numeric:tabular-nums}
    .acard video{width:100%;height:290px;object-fit:contain;background:#05060a;border-radius:12px;border:1px solid #1c2130}
    .badbox{height:90px;display:grid;place-items:center;color:var(--bad);background:#170d12;border-radius:12px;font-size:12.5px}
    .afoot{display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap}
    .afoot form{display:flex;gap:6px;margin:0}
    /* table */
    .filters{display:flex;gap:7px;flex-wrap:wrap;align-items:center;margin:0 0 12px}
    .filters a.chip{font-size:12px;padding:6px 11px;border-radius:20px;border:1px solid var(--line);background:#11141d;color:#b9c1d3}
    .filters a.chip:hover{border-color:#33405a;text-decoration:none;color:#fff}
    .filters a.chip.on{background:rgba(124,92,255,.16);border-color:rgba(124,92,255,.45);color:#c9bcff}
    .search{background:#0d1017;border:1px solid #242a3a;color:var(--text);border-radius:10px;padding:8px 12px;font:inherit;font-size:13px;min-width:220px}
    .search:focus{outline:none;border-color:#3b4a68;box-shadow:0 0 0 3px rgba(124,92,255,.14)}
    select{background:#0d1017;border:1px solid #242a3a;color:var(--text);border-radius:8px;padding:5px 7px;font:inherit;font-size:11.5px}
    .tablewrap{border:1px solid var(--line);border-radius:var(--r);overflow:auto;max-height:64vh;background:#0a0c12}
    table{width:100%;border-collapse:collapse;font-size:13px}
    th{position:sticky;top:0;z-index:2;background:#0d1018;text-align:left;padding:10px 12px;font-size:10.5px;
      text-transform:uppercase;letter-spacing:.08em;color:#7f889d;font-weight:600;border-bottom:1px solid var(--line)}
    td{padding:10px 12px;border-bottom:1px solid #151926;vertical-align:middle}
    tbody tr:hover{background:#0f121a}
    .ch{display:flex;align-items:center;gap:8px}
    .dot{width:7px;height:7px;border-radius:50%;background:#3b82f6;flex:0 0 auto}
    .dot.twitch{background:#a970ff} .dot.youtube{background:#ff4d4d}
    .sub{color:#78829a;font-size:11.5px;line-height:1.45}
    .line{margin-top:2px}
    .mono{font-family:ui-monospace,"Cascadia Mono",Consolas,monospace;font-size:11.5px}
    .dim{color:var(--dim)}
    .score{width:64px;height:6px;background:#1c2130;border-radius:5px;display:inline-block;vertical-align:middle;overflow:hidden}
    .score span{display:block;height:100%;background:linear-gradient(90deg,#22d3ee,#7c5cff);border-radius:5px}
    td i{font-style:normal;font-size:11.5px;color:#c3cad9;margin-left:7px;font-variant-numeric:tabular-nums}
    .pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:20px;font-size:11.5px;white-space:nowrap;
      background:#1a1f2c;color:#c2c9d8;border:1px solid #262c3d}
    .pill i{width:6px;height:6px;border-radius:50%;background:currentColor}
    .pill.approval{color:#f7c463;border-color:rgba(245,181,68,.3);background:rgba(245,181,68,.1)}
    .pill.published{color:#5fe6c0;border-color:rgba(45,212,167,.3);background:rgba(45,212,167,.1)}
    .pill.error{color:#ff8fa3;border-color:rgba(255,93,122,.3);background:rgba(255,93,122,.1)}
    .pill.rendered,.pill.clipped{color:#8cc5ff;border-color:rgba(59,130,246,.3);background:rgba(59,130,246,.1)}
    .pill.queued{color:#b7a6ff;border-color:rgba(124,92,255,.3);background:rgba(124,92,255,.1)}
    .pill.expired{color:#b79cff;border-color:rgba(139,92,246,.3);background:rgba(139,92,246,.12)}
    .pill.rejected{color:#98a3b8}
    .mtag{font-family:ui-monospace,Consolas,monospace;font-size:10.5px;padding:2px 7px;border-radius:6px;
      background:#141a26;border:1px solid #232b3d;color:#9fb2cc;white-space:nowrap}
    .acts{white-space:nowrap;text-align:right}
    .acts form{display:inline-flex;gap:4px;margin:0 0 0 4px;align-items:center}
    .right{text-align:right}
    /* events + feedback */
    .events{font-size:12px;color:#b9c1d3;max-height:250px;overflow:auto}
    .events div{padding:4px 0;border-bottom:1px dashed #171b26;display:flex;gap:9px}
    .events time{color:#69728a;font-family:ui-monospace,Consolas,monospace;font-size:11px;flex:0 0 auto}
    .events b{color:#d3d9e6;font-weight:600}
    .empty{color:var(--dim);padding:18px;text-align:center;font-size:12.5px}
    .banner{background:rgba(45,212,167,.1);border:1px solid rgba(45,212,167,.28);color:#a9f3dd;
      padding:11px 15px;border-radius:12px;margin-bottom:16px;font-size:13px}
    /* --- canlilik: animasyon katmani --- */
    @keyframes pulseDot{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.35;transform:scale(.72)}}
    @keyframes sweep{0%{transform:translateX(-130%)}60%,100%{transform:translateX(330%)}}
    @keyframes floaty{0%,100%{transform:translateY(0)}50%{transform:translateY(-3px)}}
    @keyframes fadeup{from{opacity:0;transform:translateY(9px)}to{opacity:1;transform:none}}
    @keyframes glowpulse{0%,100%{box-shadow:0 0 0 1px rgba(255,255,255,.05),0 8px 26px rgba(124,92,255,.16)}50%{box-shadow:0 0 0 1px rgba(34,211,238,.22),0 10px 34px rgba(34,211,238,.3)}}
    @keyframes barflow{0%,100%{filter:brightness(1)}50%{filter:brightness(1.4)}}
    @keyframes ticker{from{transform:translateX(0)}to{transform:translateX(-50%)}}
    .live i{animation:pulseDot 1.7s ease-in-out infinite}
    .logo{animation:floaty 3.8s ease-in-out infinite}
    .kpi{animation:fadeup .45s ease both}
    .kpi:nth-child(1){animation-delay:.03s}.kpi:nth-child(2){animation-delay:.07s}.kpi:nth-child(3){animation-delay:.11s}
    .kpi:nth-child(4){animation-delay:.15s}.kpi:nth-child(5){animation-delay:.19s}.kpi:nth-child(6){animation-delay:.23s}
    .kpi::before{content:"";position:absolute;inset:0;pointer-events:none;
      background:linear-gradient(105deg,transparent 32%,rgba(255,255,255,.08) 46%,transparent 60%);
      transform:translateX(-130%);animation:sweep 7s ease-in-out infinite}
    .kpi:nth-child(2n)::before{animation-delay:2.2s}.kpi:nth-child(3n)::before{animation-delay:4.1s}
    .kpi-v{transition:color .3s ease}
    .bar i{transition:width .9s cubic-bezier(.2,.8,.2,1);animation:barflow 2.8s ease-in-out infinite}
    .donut{animation:glowpulse 4.4s ease-in-out infinite}
    .acard{animation:fadeup .4s ease both}
    tbody tr{animation:fadeup .3s ease both}
    .pill.approval{animation:glowpulse 3.2s ease-in-out infinite}
    .pulse-n{position:relative}
    .pulse-n::after{content:"";position:absolute;inset:-4px;border-radius:20px;border:1px solid rgba(245,181,68,.5);animation:pulseDot 2.2s ease-in-out infinite}
    .livewrap{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
    .clock{font-family:ui-monospace,"Cascadia Mono",Consolas,monospace;font-size:13px;color:#b8c4da;font-variant-numeric:tabular-nums;
      background:#0d1119;border:1px solid var(--line);border-radius:20px;padding:6px 12px}
    .clock b{color:#eef1f8} .clock span{color:var(--dim);font-size:11px;margin-left:6px}
    .ticker{position:relative;overflow:hidden;border:1px solid var(--line);border-radius:12px;background:#0a0d14;margin:0 0 14px}
    .ticker::before,.ticker::after{content:"";position:absolute;top:0;bottom:0;width:44px;z-index:2;pointer-events:none}
    .ticker::before{left:0;background:linear-gradient(90deg,#0a0d14,transparent)}
    .ticker::after{right:0;background:linear-gradient(270deg,#0a0d14,transparent)}
    .ticker .track{display:flex;gap:30px;width:max-content;white-space:nowrap;padding:8px 14px;font-size:12px;color:#9aa6bd;
      animation:ticker 34s linear infinite}
    .ticker:hover .track{animation-play-state:paused}
    .ticker b{color:#dfe6f3;font-weight:600}
    .ticker time{color:#6e7891;font-family:ui-monospace,Consolas,monospace;font-size:11px;margin-right:7px}
    @media(prefers-reduced-motion:reduce){.kpi,.kpi::before,.logo,.live i,.donut,.bar i,.acard,tbody tr,.pill.approval,.ticker .track,.pulse-n::after{animation:none!important}}
    @media(max-width:1080px){.shell{grid-template-columns:1fr}.side{position:static;height:auto;flex-direction:row;align-items:center;flex-wrap:wrap}.side .nav{flex-direction:row}.sidefoot{display:none}.row2{grid-template-columns:1fr}}
  </style></head><body>
  <div class="shell">
    <aside class="side">
      <div class="brand"><div class="logo">🏭</div><div><b>Clip Fabrikası</b><span>operator paneli</span></div></div>
      <nav class="nav">
        <a href="#onay" class="hot ${(stats.approval || 0) > 0 ? 'pulse-n' : ''}">Onay kuyruğu <b>${stats.approval || 0}</b></a>
        <a href="#adaylar">Adaylar <b>${total}</b></a>
        <a href="#feedback">Feedback</a>
        <a href="#olaylar">Olaylar</a>
      </nav>
      <div class="sidefoot">
        <div>Batch: <b>${st.batchTimes.join(' · ')}</b></div>
        <div>Hızlı şerit: <b>30 dk</b> · TTL <b>${st.candidateTtlMin || 120}dk</b></div>
        <div>Kota: <b>${qs.used}/${qs.limit}</b> · mod <b>${modes.length}</b></div>
        <div>Odak: <b>${st.trOnly ? '🇹🇷 sadece Türk' : 'global'}</b> · TR kanal <b>${(st.trChannels || []).length}</b></div>
        <div style="margin-top:8px">127.0.0.1:${PORT} · <a href="/">yenile</a></div>
      </div>
    </aside>

    <main>
      <div class="top">
        <div>
          <h1>Kontrol Paneli</h1>
          <div class="sub2">${total} aday · son batch ${lastBatch ? ago(lastBatch) : '-'} önce · montaj modları ${modes.length}</div>
        </div>
        <div class="livewrap">
          <div class="live"><i></i> canlı</div>
          <div class="clock"><b id="clock">--:--:--</b><span id="beat">canlı veri akıyor</span></div>
        </div>
      </div>

      ${msg ? `<div class="banner">${esc(msg)}</div>` : ''}
      ${events.length ? `<div class="ticker"><div class="track">${[...events.slice(0, 10), ...events.slice(0, 10)].map((e) => `<span><time>${esc(e.ts.slice(11, 19))}</time><b>${esc(e.kind)}</b> ${esc(String(e.detail || '').slice(0, 90))}</span>`).join('')}</div></div>` : ''}

      <div class="kpis">
        ${kpi('Onay bekliyor', stats.approval || 0, 'telif onayı gerekiyor', 'warn', 'approval')}
        ${kpi('Kuyrukta', stats.queued || 0, 'taze aday', '', 'queued')}
        ${kpi('Montaj', stats.rendered || 0, 'render tamam', '', 'rendered')}
        ${kpi('Yayında', stats.published || 0, 'YouTube', 'okc', 'published')}
        ${kpi('Hata', stats.error || 0, 'tekrar denenebilir', 'bad', 'error')}
        <div class="kpi ${qs.ok ? '' : 'bad'}">
          <span class="kpi-l">Bugünkü kota</span>
          <b class="kpi-v" data-live="quota">${qs.used}/${qs.limit}</b>
          <span class="kpi-s">kalan ${qs.remaining} yükleme</span>
          <div class="bar"><i id="quota-bar" style="width:${Math.min(100, (qs.used / qs.limit) * 100).toFixed(1)}%"></i></div>
        </div>
      </div>

      <div class="row2">
        <div class="card">
          <h3>Aday akışı</h3>
          ${activity(all)}
        </div>
        <div class="card">
          <h3>Durum dağılımı</h3>
          ${donut(stats)}
        </div>
      </div>

      <div class="toolbar" style="margin-top:14px">
        <form method="post" action="/run-batch"><button class="ok">▶ Batch çalıştır</button></form>
        <form method="post" action="/retry-errors"><button>↻ Hataları dene</button></form>
        <form method="post" action="/expire"><button>⏳ Süresi geçenleri düş</button></form>
        <form method="post" action="/cleanup"><button>🧹 Eski medyayı temizle</button></form>
        <form method="post" action="/sync"><button>🔁 Onayları senkronla</button></form>
      </div>

      <h2 id="onay">🚦 Onay Kuyruğu <span class="cnt">${approvals.pending.length} bekliyor${qs.ok ? '' : ' · kota doldu'}</span></h2>
      ${approvals.pending.length
        ? `<div class="agrid">${approvals.pending.map(appr).join('')}</div>`
        : '<div class="card empty">Bekleyen onay yok 👍</div>'}

      <h2 id="adaylar">📋 Adaylar <span class="cnt">${shown.length} / ${total} gösteriliyor</span></h2>
      <div class="filters">
        <a class="chip ${filter.status === 'all' ? 'on' : ''}" href="/?s=all&n=${filter.n}">Tümü ${total}</a>
        ${STATUSES.filter((s) => stats[s]).map((s) =>
          `<a class="chip ${filter.status === s ? 'on' : ''}" href="/?s=${s}&n=${filter.n}">${STATUS_TR[s]} ${stats[s]}</a>`).join('')}
        <input id="q-search" class="search" type="search" placeholder="kanal / gerekçe / mod ara…" value="${esc(filter.q)}">
        <select id="nsel" onchange="location.href='/?s=${filter.status}&n='+this.value">
          ${[50, 100, 300, 1000].map((n) => `<option value="${n}" ${filter.n === n ? 'selected' : ''}>${n} satır</option>`).join('')}
        </select>
      </div>
      <div class="tablewrap">
        <table>
          <thead><tr><th>Kanal / gerekçe</th><th>Skor</th><th>Montaj</th><th>Durum</th><th>Saat</th><th class="right">Aksiyon</th></tr></thead>
          <tbody id="cand-body">${shown.map(row).join('') || '<tr><td colspan="6" class="empty">kayıt yok</td></tr>'}</tbody>
        </table>
      </div>

      <div class="row2" style="margin-top:22px">
        <div>
          <h2 id="feedback">📊 Feedback <span class="cnt">gerçek izlenmeler</span></h2>
          <div class="tablewrap" style="max-height:320px">
            <table>
              <thead><tr><th>Video</th><th>Mod</th><th>Skor</th><th>İzlenme</th><th>Like</th></tr></thead>
              <tbody>${fb.map((f) => `<tr>
                <td>${esc((f.title || '').slice(0, 52))}</td>
                <td>${f.trend_mode ? `<span class="mtag">${esc(f.trend_mode)}</span>` : '<span class="dim">-</span>'}</td>
                <td>${Math.round(f.score || 0)}</td>
                <td><b>${f.views}</b></td><td>${f.likes}</td></tr>`).join('')
                || '<tr><td colspan="5" class="empty">veri yok - ilk yayından sonra dolar</td></tr>'}</tbody>
            </table>
          </div>
        </div>
        <div>
          <h2 id="olaylar">🕒 Son Olaylar</h2>
          <div class="card events">${events.map((e) =>
            `<div><time>${e.ts.slice(11, 19)}</time><span><b>${esc(e.kind)}</b> ${esc(e.detail)}</span></div>`).join('')
            || '<div class="dim">olay yok</div>'}</div>
        </div>
      </div>
    </main>
  </div>
  <script>
  (function(){
    var s=document.getElementById('q-search');
    function filter(){
      var v=(s.value||'').toLowerCase();
      var rows=document.querySelectorAll('#cand-body tr[data-k]');
      for(var i=0;i<rows.length;i++){ rows[i].style.display = rows[i].getAttribute('data-k').indexOf(v)>=0 ? '' : 'none'; }
    }
    if(s){ s.addEventListener('input',filter); }

    var clockEl=document.getElementById('clock'), beatEl=document.getElementById('beat');
    var last=Date.now();
    function pad(n){ return (n<10?'0':'')+n; }
    function drawClock(){
      var d=new Date();
      if(clockEl) clockEl.textContent=pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds());
      if(beatEl){
        var sec=Math.round((Date.now()-last)/1000);
        beatEl.textContent = sec<2 ? 'canlı veri akıyor' : 'güncellendi '+sec+' sn önce';
      }
    }
    setInterval(drawClock,1000); drawClock();

    // KPI sayilarini yumusak sayac animasyonuyla guncelle
    function animate(el,to){
      var from=parseInt(String(el.textContent).replace(/[^\d]/g,''),10)||0;
      to=parseInt(to,10)||0;
      if(from===to || document.hidden){ el.textContent=to; return; }
      var t0=performance.now(), dur=420;
      function step(t){
        var k=Math.min(1,(t-t0)/dur);
        el.textContent=Math.round(from+(to-from)*(1-Math.pow(1-k,3)));
        if(k<1) requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    }

    function tick(){
      fetch('/api/stats',{cache:'no-store'}).then(function(r){return r.ok?r.json():null;}).then(function(j){
        if(!j) return;
        last=Date.now();
        document.querySelectorAll('[data-live]').forEach(function(el){
          var k=el.getAttribute('data-live');
          if(k==='quota'){ el.textContent=j.quota.used+'/'+j.quota.limit; }
          else if(j.values[k]!==undefined){ animate(el,j.values[k]); }
        });
        var bar=document.getElementById('quota-bar');
        if(bar){ bar.style.width=Math.min(100,100*j.quota.used/Math.max(1,j.quota.limit))+'%'; }
        var badge=document.querySelector('.nav a.hot b');
        if(badge && j.values.approval!==undefined){ badge.textContent=j.values.approval; }
      }).catch(function(){ if(beatEl) beatEl.textContent='bağlantı bekleniyor'; });
    }
    setInterval(tick,10000);
  })();
  </script>
  </body></html>`;
}

// iki onay kaynagini (DB status='approval' + approvals.json) tek hale getir
function syncApprovals(q) {
  const pendingIds = new Set(loadApprovals().pending.map((p) => p.id));
  const dbApprovals = q.all().filter((c) => c.status === 'approval' && !pendingIds.has(c.id));
  let added = 0, retired = 0;
  for (const c of dbApprovals) {
    if (c.output_path && fs.existsSync(c.output_path)) {
      pushApproval(c, c.output_path, { title: `${c.channel} - ${(c.reason || 'klip').slice(0, 60)}` });
      added++;
    } else {
      q.setStatus(c.id, 'expired');
      retired++;
    }
  }
  const pendingIdsAfter = new Set(loadApprovals().pending.map((p) => p.id));
  for (const p of loadApprovals().pending) {
    const cand = q.get(p.id);
    if (!cand) continue;
    // ytclips gibi akislar onayi approvals.json'a yazip DB'de 'rendered' birakmis olabilir:
    // panel KPI/rozeti onay kuyruguyla ayni sayiyi gostersin
    if (cand.status === 'rendered') { q.setStatus(p.id, 'approval'); continue; }
    if (!cand.output_path || !fs.existsSync(cand.output_path)) {
      decideApproval(p.id, false);
      q.setStatus(p.id, 'rejected');
      retired++;
    }
  }
  if (added || retired) log('panel', `onay senkron: +${added} eklendi, ${retired} emekli`);
  return { added, retired, pending: pendingIdsAfter.size };
}

// yeniden montajdan sonra onay kaydindaki dosya yolunu guncelle
function repointApproval(id, output) {
  const a = loadApprovals();
  const p = a.pending.find((x) => x.id === id);
  if (!p) return false;
  p.output = output;
  fs.writeFileSync(path.join(DATA, 'approvals.json'), JSON.stringify(a, null, 2), 'utf8');
  return true;
}

// panelden yayinla: onay kararini tuket, yukle, hata olursa onaya geri koy
async function publishFromPanel(q, id) {
  const item = decideApproval(id, true);
  if (!item) return { ok: false, msg: 'Onay kaydı bulunamadı (önce senkronla)' };
  const cand = q.get(id);
  const file = cand && cand.output_path;
  if (!cand || !file || !fs.existsSync(file)) {
    if (cand) pushApproval(cand, file || '', { title: item.title });
    return { ok: false, msg: 'Klip dosyası bulunamadı, onay kuyruğuna geri kondu' };
  }
  try {
    const r2 = await youtubeUpload({
      file,
      meta: {
        title: item.title || `${cand.channel} klip`,
        description: `#shorts ${cand.channel}${cand.trend_mode ? ` · ${cand.trend_mode}` : ''}`,
        tags: ['shorts', 'clips', cand.channel],
      },
      env: process.env,
      settings: settings(),
    });
    q.setPublished(id, r2.url);
    q.addFeedback({
      video_id: r2.id, url: r2.url, title: item.title, score: cand.score,
      trend_mode: cand.trend_mode || 'panel-onay', views: 0, likes: 0,
    });
    q.event('publish', `${cand.channel} panelden yayinlandi: ${r2.url}`);
    log('panel', `onaylandi ve yayinlandi: ${r2.url}`);
    return { ok: true, msg: `YouTube yayını tamam: ${r2.url}` };
  } catch (e) {
    pushApproval(cand, file, { title: item.title });
    q.setStatus(id, 'approval');
    if (e.code !== 'QUOTA') q.setError(id, `panel yayin: ${e.message}`);
    log('panel', `onay yayini basarisiz: ${e.message}`);
    return { ok: false, msg: `Yayın başarısız: ${e.message}` };
  }
}

// panelden yeniden montaj (arka planda)
async function remixCandidate(q, id, mode) {
  const cand = q.get(id);
  const src = cand && cand.clip_path;
  if (!cand || !src || !fs.existsSync(src)) return { ok: false, msg: 'Kaynak klip dosyası yok' };
  try {
    const r = await renderWithMode({ cand, sourceFile: src, mode, settings: settings() });
    q.setOutput(id, r.output, r.mode);
    repointApproval(id, r.output);
    q.event('remix', `${cand.channel} yeniden montaj [${r.mode}] ${r.duration.toFixed(1)}s`);
    return { ok: true, msg: `Yeniden montaj tamam [${r.mode}]` };
  } catch (e) {
    q.setError(id, `remix: ${e.message}`);
    log('panel', `remix hata: ${e.message}`);
    return { ok: false, msg: `Yeniden montaj başarısız: ${e.message}` };
  }
}

function startPanel() {
  loadEnv();
  const q = createQueue();

  try { const s0 = syncApprovals(q); if (s0.added || s0.retired) console.log(`onay senkron: +${s0.added}, -${s0.retired}`); } catch (e) { log('panel', `senkron hata: ${e.message}`); }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const go = (qs2) => { res.writeHead(302, { Location: '/' + (qs2 || '') }); res.end(); };

    if (u.pathname === '/clip') {
      const id = u.searchParams.get('id');
      const cand = q.get(id);
      const f = cand && cand.output_path;
      if (!f || !fs.existsSync(f)) return res.writeHead(404).end('yok');
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': fs.statSync(f).size });
      return fs.createReadStream(f).pipe(res);
    }

    if (u.pathname === '/api/stats') {
      const st = settings();
      const s = q.stats();
      const qs = quota.status(st);
      const body = JSON.stringify({
        values: {
          approval: s.approval || 0, queued: s.queued || 0, rendered: s.rendered || 0,
          published: s.published || 0, error: s.error || 0, expired: s.expired || 0,
        },
        quota: { used: qs.used, limit: qs.limit, remaining: qs.remaining, ok: qs.ok },
        pendingApprovals: loadApprovals().pending.length,
        ts: new Date().toISOString(),
      });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(body);
    }

    if (u.pathname === '/approve' && req.method === 'POST') {
      const body = await readBody(req);
      const id = body.get('id');
      const approve = body.get('decision') === '1';
      if (approve) {
        const r = await publishFromPanel(q, id);
        return go('?msg=' + encodeURIComponent(r.msg));
      }
      const item = decideApproval(id, false);
      if (item) {
        q.setStatus(id, 'rejected');
        return go('?msg=' + encodeURIComponent('Klip reddedildi'));
      }
      return go();
    }

    if (u.pathname === '/action' && req.method === 'POST') {
      const body = await readBody(req);
      const op = body.get('op');
      const id = body.get('id');

      if (op === 'retry') {
        const cand = q.get(id);
        if (cand) { q.setStatus(id, 'queued'); q.event('retry', `${cand.channel} elle tekrar kuyruga alindi`); }
        return go('?msg=' + encodeURIComponent('Aday yeniden kuyruğa alındı'));
      }
      if (op === 'expire') {
        const cand = q.get(id);
        if (cand) q.setStatus(id, 'expired');
        return go('?msg=' + encodeURIComponent('Aday süresi geçti olarak işaretlendi'));
      }
      if (op === 'remix') {
        const mode = body.get('mode');
        const cand = q.get(id);
        if (!cand) return go('?msg=' + encodeURIComponent('Aday bulunamadı'));
        // uzun surebilir: istegi hemen kapat, isi arka planda surdur
        res.writeHead(302, { Location: '/?msg=' + encodeURIComponent(`Yeniden montaj başladı [${mode}] - bitince satırda görünür`) });
        res.end();
        remixCandidate(q, id, mode).catch((e) => log('panel', `remix bg: ${e.message}`));
        return;
      }
      return go();
    }

    if (u.pathname === '/run-batch' && req.method === 'POST') {
      res.writeHead(202, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<meta http-equiv="refresh" content="3;url=/">batch tetiklendi, rapora yazılıyor…');
      require('./batch').runBatch().catch((e) => log('panel', `batch hata: ${e.message}`));
      return;
    }

    if (u.pathname === '/retry-errors' && req.method === 'POST') {
      const n = q.requeueErrors(20);
      return go('?msg=' + encodeURIComponent(`${n} hata yeniden kuyruğa alındı`));
    }
    if (u.pathname === '/expire' && req.method === 'POST') {
      const st = settings();
      const n = q.expireStale(Number(st.candidateExpireMin || 360));
      return go('?msg=' + encodeURIComponent(`${n} süresi geçmiş aday 'expired' işaretlendi`));
    }
    if (u.pathname === '/sync' && req.method === 'POST') {
      const r = syncApprovals(q);
      return go('?msg=' + encodeURIComponent(`Onay senkron: +${r.added} eklendi, ${r.retired} emekli, ${r.pending} bekliyor`));
    }
    if (u.pathname === '/cleanup' && req.method === 'POST') {
      const st = settings();
      const n = q.cleanupMedia(Number(st.keepClipsHours || 72));
      return go('?msg=' + encodeURIComponent(`${n} eski klip medyası silindi`));
    }

    const filter = {
      q: (u.searchParams.get('q') || '').trim(),
      status: u.searchParams.get('s') || 'all',
      n: Number(u.searchParams.get('n')) || 100,
    };
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html(q, filter, u.searchParams.get('msg') || ''));
  });

  server.listen(PORT, '127.0.0.1', () => {
    log('panel', `Panel hazir: http://127.0.0.1:${PORT}`);
    console.log(`🏭 Panel: http://127.0.0.1:${PORT}  (PIN yok - acik)`);
  });
  return server;
}

function readBody(req) {
  return new Promise((resolve) => {
    let d = '';
    req.on('data', (c) => (d += c));
    req.on('end', () => resolve(new URLSearchParams(d)));
  });
}

module.exports = { startPanel };
