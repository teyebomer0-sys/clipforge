'use strict';
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { DATA, ensureDirs, nowIso, id } = require('./util');

function openDb(file) {
  ensureDirs();
  const db = new DatabaseSync(file || path.join(DATA, 'queue.db'));
  // watcher + batch + panel ayni DB'ye yaziyor: "database is locked" icin bekleme suresi
  try { db.exec('PRAGMA busy_timeout = 8000'); } catch (_) {}
  try { db.exec('PRAGMA journal_mode = WAL'); } catch (_) {}
  db.exec(`
    CREATE TABLE IF NOT EXISTS candidates (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      channel TEXT NOT NULL,
      detected_at TEXT NOT NULL,
      score REAL NOT NULL,
      reason TEXT,
      metrics TEXT,
      chat_excerpt TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      clip_path TEXT,
      output_path TEXT,
      published_url TEXT,
      error TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      kind TEXT NOT NULL,
      detail TEXT
    );
    CREATE TABLE IF NOT EXISTS feedback (
      video_id TEXT PRIMARY KEY,
      url TEXT,
      title TEXT,
      score REAL,
      trend_mode TEXT,
      views INTEGER DEFAULT 0,
      likes INTEGER DEFAULT 0,
      checked_at TEXT,
      notes TEXT
    );
  `);
  // hafif migration: attempts + trend_mode kolonlari (eski DB'lerde yok)
  try { db.exec('ALTER TABLE candidates ADD COLUMN attempts INTEGER DEFAULT 0'); } catch (_) {}
  try { db.exec('ALTER TABLE candidates ADD COLUMN trend_mode TEXT'); } catch (_) {}
  return db;
}

// --- medya temizligi yardimcilari (sadece data/ altina dokunur) ---
function insideData(p) {
  try {
    const root = path.resolve(DATA) + path.sep;
    return path.resolve(p).startsWith(root);
  } catch (_) { return false; }
}

function dropMedia(row) {
  const files = [row.clip_path, row.output_path].filter(Boolean).filter(insideData);
  for (const f of files) {
    try { fs.rmSync(f, { force: true }); } catch (_) {}
  }
  // adayin klip klasoru (data/clips/<id>) - icinde kalinti kaldiysa sil
  const dir = path.join(DATA, 'clips', String(row.id));
  try { if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

function createQueue(file) {
  const db = openDb(file);
  const stmt = {
    insert: db.prepare(`INSERT INTO candidates (id,platform,channel,detected_at,score,reason,metrics,chat_excerpt,status,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`),
    byId: db.prepare('SELECT * FROM candidates WHERE id=?'),
    byStatus: db.prepare('SELECT * FROM candidates WHERE status=? ORDER BY score DESC'),
    freshQueued: db.prepare(`SELECT * FROM candidates WHERE status='queued' AND detected_at >= ?
      ORDER BY score DESC LIMIT ?`),
    setStatus: db.prepare('UPDATE candidates SET status=?, updated_at=? WHERE id=?'),
    setClip: db.prepare('UPDATE candidates SET clip_path=?, status=?, updated_at=? WHERE id=?'),
    setOutput: db.prepare('UPDATE candidates SET output_path=?, trend_mode=COALESCE(?, trend_mode), status=?, updated_at=? WHERE id=?'),
    setPublished: db.prepare('UPDATE candidates SET published_url=?, status=?, updated_at=? WHERE id=?'),
    setError: db.prepare('UPDATE candidates SET error=?, status=?, updated_at=? WHERE id=?'),
    clearPaths: db.prepare('UPDATE candidates SET clip_path=NULL, output_path=NULL, updated_at=? WHERE id=?'),
    countByStatus: db.prepare('SELECT status, COUNT(*) AS n FROM candidates GROUP BY status'),
    event: db.prepare('INSERT INTO events (ts,kind,detail) VALUES (?,?,?)'),
    recentEvents: db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT ?'),
    upsertFeedback: db.prepare(`INSERT INTO feedback (video_id,url,title,score,trend_mode,views,likes,checked_at)
      VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(video_id) DO UPDATE SET views=excluded.views, likes=excluded.likes, checked_at=excluded.checked_at`),
    allFeedback: db.prepare('SELECT * FROM feedback ORDER BY checked_at DESC'),
    expireStale: db.prepare(`UPDATE candidates SET status='expired', updated_at=? WHERE status='queued' AND detected_at < ?`),
    errorRows: db.prepare(`SELECT * FROM candidates WHERE status='error' ORDER BY detected_at DESC LIMIT ?`),
    requeueRow: db.prepare(`UPDATE candidates SET status='queued', error=NULL, attempts=COALESCE(attempts,0)+1, updated_at=? WHERE id=?`),
    mediaRows: db.prepare(`SELECT id, clip_path, output_path FROM candidates
      WHERE status IN ('published','rejected','expired','error') AND updated_at < ? AND (clip_path IS NOT NULL OR output_path IS NOT NULL)`),
    terminalRows: db.prepare(`SELECT id, clip_path, output_path FROM candidates
      WHERE status IN ('published','error','rejected','expired') AND updated_at < ?`),
  };

  const api = {
    db,
    addCandidate({ platform, channel, score, reason, metrics, chatExcerpt }) {
      const cid = id();
      stmt.insert.run(cid, platform, channel, nowIso(), score,
        reason || '', JSON.stringify(metrics || {}),
        JSON.stringify(chatExcerpt || []).slice(0, 4000), 'queued', nowIso());
      api.event('candidate', `${platform}:${channel} score=${score} ${reason || ''}`);
      return cid;
    },
    get: (cid) => stmt.byId.get(cid),
    list: (status) => stmt.byStatus.all(status),
    all: () => db.prepare('SELECT * FROM candidates ORDER BY detected_at DESC').all(),
    setStatus: (cid, status) => stmt.setStatus.run(status, nowIso(), cid),
    setClip: (cid, p) => stmt.setClip.run(p, 'clipped', nowIso(), cid),
    setOutput: (cid, p, mode) => stmt.setOutput.run(p, mode || null, 'rendered', nowIso(), cid),
    setPublished: (cid, url) => stmt.setPublished.run(url, 'published', nowIso(), cid),
    setError: (cid, e) => stmt.setError.run(String(e).slice(0, 500), 'error', nowIso(), cid),
    stats() {
      const out = {};
      for (const r of stmt.countByStatus.all()) out[r.status] = r.n;
      return out;
    },
    event(kind, detail) { stmt.event.run(nowIso(), kind, detail || ''); },
    events(limit = 50) { return stmt.recentEvents.all(limit); },
    addFeedback(row) { stmt.upsertFeedback.run(row.video_id, row.url, row.title, row.score, row.trend_mode, row.views || 0, row.likes || 0, nowIso()); },
    feedback() { return stmt.allFeedback.all(); },

    // --- yeni: sadece son N dakikada yakalanmis adaylar (canli yayin hala acik) ---
    listQueuedFresh(limit = 10, ttlMin = 120) {
      const cutoff = new Date(Date.now() - ttlMin * 60000).toISOString();
      return stmt.freshQueued.all(cutoff, limit);
    },

    // --- yeni: suresi gecmis (yayini bitmis) adaylari emekliye ayir ---
    expireStale(ttlMin = 360) {
      const cutoff = new Date(Date.now() - ttlMin * 60000).toISOString();
      const r = stmt.expireStale.run(nowIso(), cutoff);
      const n = Number(r.changes || 0);
      if (n) api.event('expire', `${n} aday 'expired' (TTL ${ttlMin}dk)`);
      return n;
    },

    // --- yeni: hatalari tekrar kuyruga al (en fazla `limit` adet) ---
    requeueErrors(limit = 10) {
      const rows = stmt.errorRows.all(limit);
      for (const r of rows) stmt.requeueRow.run(nowIso(), r.id);
      if (rows.length) api.event('retry', `${rows.length} hata yeniden kuyruga alindi`);
      return rows.length;
    },

    // --- yeni: keepClipsHours'tan eski kliplerin medyasini sil (DB satiri kalir) ---
    cleanupMedia(hours = 72) {
      const cutoff = new Date(Date.now() - hours * 3600000).toISOString();
      const rows = stmt.mediaRows.all(cutoff);
      for (const r of rows) {
        dropMedia(r);
        stmt.clearPaths.run(nowIso(), r.id);
      }
      if (rows.length) api.event('retention', `${rows.length} eski klip medyasi silindi (>${hours}sa)`);
      return rows.length;
    },

    cleanupOld(days = 7) {
      const cutoff = new Date(Date.now() - days * 86400000).toISOString();
      const rows = stmt.terminalRows.all(cutoff);
      for (const r of rows) dropMedia(r);
      db.prepare(`DELETE FROM candidates WHERE status IN ('published','error','rejected','expired') AND updated_at < ?`).run(cutoff);
      return rows.length;
    },
  };
  return api;
}

module.exports = { createQueue };
