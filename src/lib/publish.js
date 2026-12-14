'use strict';
/*
  publish.js - yayin katmani
  - YouTube: OAuth2 (refresh token) + resmi resumable upload (googleapis yok, saf fetch)
  - TikTok / Instagram: stub (Faz 3 - onay/entegrasyon sonra)
  - Telif onay kapisi: permission granted -> otomatik, unknown -> approval kuyruk, denied -> hic
  - seo: gta6-kit/seo-pack.js JSON uretimi eklentisi (baslik/aciklama/etiket)
*/
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { DATA, log, loadJson, saveJson } = require('./util');
const quota = require('./quota');

const OAUTH = 'https://oauth2.googleapis.com/token';
const YT_UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';

function approvalsFile() { return path.join(DATA, 'approvals.json'); }
function loadApprovals() { return loadJson(approvalsFile(), { pending: [], history: [] }); }
function saveApprovals(a) { saveJson(approvalsFile(), a); }

// ---------- telif onay kapiisi ----------
function permissionOf(channel, streamers) {
  const c = (streamers.channels || []).find(
    (x) => (x.login || '').toLowerCase() === String(channel).toLowerCase()
  );
  return c ? c.permission || 'unknown' : 'unknown';
}

function needsApproval(cand, streamers, settings) {
  if (cand.permission === 'granted') return false;
  if (settings.approvalRequiredForUnknown === false) return false;
  return true; // unknown
}

function pushApproval(cand, output, meta) {
  const a = loadApprovals();
  if (a.pending.some((p) => p.id === cand.id)) return;
  a.pending.unshift({
    id: cand.id, platform: cand.platform, channel: cand.channel, score: cand.score,
    reason: cand.reason, output, title: meta.title, createdAt: new Date().toISOString(),
  });
  saveApprovals(a);
  log('publish', `${cand.id} ONAY KUYRUGUNA alindi (#${cand.channel})`);
}

function decideApproval(id, approve) {
  const a = loadApprovals();
  const idx = a.pending.findIndex((p) => p.id === id);
  if (idx === -1) return null;
  const [item] = a.pending.splice(idx, 1);
  item.decision = approve ? 'approved' : 'rejected';
  item.decidedAt = new Date().toISOString();
  a.history.unshift(item);
  saveApprovals(a);
  return item;
}

// ---------- YouTube OAuth ----------
async function refreshToken(env) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REFRESH_TOKEN) {
    throw new Error('YouTube OAuth eksik (CLIENT_ID/SECRET/REFRESH_TOKEN) - .env doldur');
  }
  const body = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    refresh_token: env.GOOGLE_REFRESH_TOKEN,
    grant_type: 'refresh_token',
  });
  const res = await fetch(OAUTH, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`oauth token ${res.status}: ${await res.text()}`);
  const j = await res.json();
  return j.access_token;
}

// SEO paketi uret (gta6-kit seo-pack.js'e bagli degil - kendi basit versiyonu, kit haric de calisir)
function seoMeta({ title, channel, reason, trendMode }) {
  const base = `${title}`.slice(0, 95);
  const tags = ['twitch clips', 'funny moments', 'viral clip', 'shorts', 'gaming', channel, trendMode]
    .concat(String(reason || '').toLowerCase().split(/\W+/).filter((w) => w.length > 3).slice(0, 6));
  const description =
    `${base}\n\nOtomatik klip: #${channel} yayinindan yakalandi. Trend mod: ${trendMode}.\n\n` +
    `#shorts #viral #${channel.replace(/\W+/g, '')} #gaming`;
  return { title: base, description, tags: [...new Set(tags)].slice(0, 28) };
}

// resumable upload (gunluk kota freni: settings.dailyUploadLimit)
async function youtubeUpload({ file, meta, env, settings }) {
  const qs = quota.status(settings);
  if (!qs.ok) {
    const err = new Error(`KOTA: gunluk yukleme limiti doldu (${qs.used}/${qs.limit}) - yarin devam`);
    err.code = 'QUOTA';
    throw err;
  }
  const access = await refreshToken(env);
  const stat = fs.statSync(file);
  const start = await fetch(YT_UPLOAD, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${access}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(stat.size),
      'X-Upload-Content-Type': 'video/mp4',
    },
    body: JSON.stringify({
      snippet: { title: meta.title.slice(0, 100), description: meta.description, tags: meta.tags, categoryId: '24' },
      status: { privacyStatus: meta.privacy || 'public', selfDeclaredMadeForKids: false },
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!start.ok) throw new Error(`yt init ${start.status}: ${await start.text()}`);
  const uploadUrl = start.headers.get('location');
  if (!uploadUrl) throw new Error('yt upload url yok');

  const buf = fs.readFileSync(file);
  const up = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(buf.length) },
    body: buf,
    signal: AbortSignal.timeout(300000),
  });
  if (!up.ok) throw new Error(`yt upload ${up.status}: ${await up.text()}`);
  const j = await up.json();
  const url = `https://www.youtube.com/watch?v=${j.id}`;
  quota.consume(settings); // sadece basarili yuklemede say
  log('publish', `YouTube YAYINLANDI: ${url} "${meta.title}" (kota ${quota.status(settings).used}/${quota.status(settings).limit})`);
  return { id: j.id, url };
}

// ---------- stublar (Faz 3) ----------
async function tiktokUpload({ file, meta }) {
  log('publish', `TikTok STUB (onay bekleniyor): ${path.basename(file)} "${meta.title}"`);
  return { stub: true, platform: 'tiktok', note: 'Content Posting API onayi beklenecek' };
}
async function instagramUpload({ file, meta }) {
  log('publish', `Instagram Reels STUB: ${path.basename(file)} "${meta.title}"`);
  return { stub: true, platform: 'instagram', note: 'Graph API business hesap gerekli' };
}

// ana yayin akisi
async function publishCandidate({ cand, output, plan, env, settings, streamers, skipApproval = false }) {
  const meta = seoMeta({
    title: `${cand.channel} - ${(plan && plan.title) || 'viral an'} | ${plan ? plan.trend_mode : 'montaj'}`,
    channel: cand.channel, reason: cand.reason, trendMode: (plan && plan.trend_mode) || 'montaj',
  });

  const perm = permissionOf(cand.channel, streamers);
  if (perm === 'denied') return { skipped: 'denied' };

  if (!skipApproval && needsApproval({ ...cand, permission: perm }, streamers, settings)) {
    pushApproval(cand, output, meta);
    return { pendingApproval: true };
  }

  const results = {};
  if (settings.platforms?.youtube) {
    try {
      results.youtube = await youtubeUpload({ file: output, meta, env, settings });
    } catch (e) {
      if (e.code === 'QUOTA') {
        // kota doldu: klibi kaybetme - onay kuyruguna park et
        pushApproval(cand, output, meta);
        return { pendingApproval: true, quotaBlocked: true, message: e.message };
      }
      results.youtube = { error: e.message };
      log('publish', `YouTube hata: ${e.message}`);
    }
  }
  if (settings.platforms?.tiktok) results.tiktok = await tiktokUpload({ file: output, meta });
  if (settings.platforms?.instagram) results.instagram = await instagramUpload({ file: output, meta });
  results.meta = meta;
  return results;
}

module.exports = {
  publishCandidate, youtubeUpload, seoMeta, pushApproval, decideApproval,
  loadApprovals, permissionOf, needsApproval, refreshToken,
};
