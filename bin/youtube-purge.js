#!/usr/bin/env node
'use strict';
/*
  bin/youtube-purge.js - kanaldaki (kendi hesabin) TUM videolari listeler / siler

  Kullanim:
    node bin/youtube-purge.js          -> sadece listeler (silmez)
    node bin/youtube-purge.js --yes    -> listeler ve hepsini siler

  Gerekli yetki: youtube.force-ssl (bin/oauth-once.js bunu ister).
  Silme geri alinamaz.
*/
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { refreshToken } = require(path.join(ROOT, 'src/lib/publish'));

const API = 'https://www.googleapis.com/youtube/v3';
const ENV_FILE = path.join(ROOT, '.env');

function loadEnv() {
  if (!fs.existsSync(ENV_FILE)) return {};
  const out = {};
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && m[2] && !m[2].startsWith('#')) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

async function api(token, urlPath, init) {
  const res = await fetch(`${API}/${urlPath}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init && init.headers) },
    signal: AbortSignal.timeout(20000),
  });
  const txt = await res.text();
  let body = null;
  try { body = txt ? JSON.parse(txt) : null; } catch (_) { body = { raw: txt.slice(0, 300) }; }
  return { status: res.status, ok: res.ok, body };
}

(async () => {
  const doDelete = process.argv.includes('--yes');
  const env = { ...process.env, ...loadEnv() };
  const token = await refreshToken(env);

  const ch = await api(token, 'channels?part=snippet,contentDetails&mine=true');
  if (!ch.ok) {
    console.error(`KANAL OKUNAMADI (${ch.status}):`, JSON.stringify(ch.body).slice(0, 400));
    console.error('Yetki yetersizse: node bin/oauth-once.js ile youtube.force-ssl iznini ver.');
    process.exit(1);
  }
  const channel = (ch.body.items || [])[0];
  if (!channel) { console.error('Kanal bulunamadi.'); process.exit(1); }
  const uploads = channel.contentDetails.relatedPlaylists.uploads;
  console.log(`KANAL: ${channel.snippet.title} (${channel.id})`);
  console.log(`uploads playlist: ${uploads}`);

  let ids = [];
  let pageToken = '';
  do {
    const q = `playlistItems?part=contentDetails&maxResults=50&playlistId=${uploads}` + (pageToken ? `&pageToken=${pageToken}` : '');
    const r = await api(token, q);
    if (!r.ok) { console.error(`LISTE HATASI (${r.status}):`, JSON.stringify(r.body).slice(0, 400)); process.exit(1); }
    ids = ids.concat((r.body.items || []).map((i) => i.contentDetails.videoId));
    pageToken = (r.body.nextPageToken || '');
  } while (pageToken);

  ids = [...new Set(ids)];
  console.log(`TOPLAM VİDEO: ${ids.length}\n`);
  if (!ids.length) { console.log('Silinecek video yok - kanal bos.'); return; }

  // baslik + izlenme
  const meta = {};
  for (let i = 0; i < ids.length; i += 50) {
    const r = await api(token, `videos?part=snippet,statistics&id=${ids.slice(i, i + 50).join(',')}`);
    if (!r.ok) { console.error(`DETAY HATASI (${r.status}):`, JSON.stringify(r.body).slice(0, 300)); break; }
    for (const v of r.body.items || []) {
      meta[v.id] = { title: v.snippet.title, views: (v.statistics && v.statistics.viewCount) || '0', at: v.snippet.publishedAt };
    }
  }
  ids.forEach((id, n) => {
    const m = meta[id] || { title: '(bilinmiyor)', views: '?', at: '' };
    console.log(`${String(n + 1).padStart(2, '0')}. ${id}  ${String(m.views).padStart(6)} izlenme  ${String(m.at).slice(0, 10)}  ${m.title.slice(0, 70)}`);
  });

  if (!doDelete) {
    console.log('\nSadece listeleme modu. Silmek icin: node bin/youtube-purge.js --yes');
    return;
  }

  console.log('\n=== SILME BASLIYOR ===');
  let ok = 0;
  const fail = [];
  for (const id of ids) {
    const r = await api(token, `videos?id=${id}`, { method: 'DELETE' });
    if (r.ok) { ok++; console.log(`silindi  ${id}`); }
    else { fail.push(id); console.log(`HATA     ${id}  (${r.status}) ${JSON.stringify(r.body).slice(0, 160)}`); }
  }
  console.log(`\nOZET: ${ok}/${ids.length} silindi, ${fail.length} basarisiz`);
  if (fail.length) { console.log('Basarisiz:', fail.join(', ')); process.exitCode = 1; }
})().catch((e) => { console.error(e.message || e); process.exit(1); });
