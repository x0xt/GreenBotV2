// filter/filterDb.js
// SQLite persistence for content filter decisions and hash blocklist.
// Uses better-sqlite3 (synchronous) — same pattern as src/features/todo/dao.js.

import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { FILTER_DB_PATH } from '../src/shared/constants.js';

let db;

export function initFilterDb() {
  const dir = path.dirname(FILTER_DB_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  db = new Database(FILTER_DB_PATH);
  db.pragma('journal_mode = WAL');

  db.exec(`
    CREATE TABLE IF NOT EXISTS filter_log (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      ts            INTEGER NOT NULL,
      filepath      TEXT    NOT NULL,
      hash_md5      TEXT,
      decision      TEXT    NOT NULL CHECK(decision IN ('cached','blocked_save','blocked_post')),
      reason        TEXT,
      nsfwjs_json   TEXT,
      moondream_raw TEXT,
      source_url    TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_fl_ts       ON filter_log(ts);
    CREATE INDEX IF NOT EXISTS idx_fl_decision ON filter_log(decision);
    CREATE INDEX IF NOT EXISTS idx_fl_hash     ON filter_log(hash_md5);

    CREATE TABLE IF NOT EXISTS hash_blocklist (
      hash_md5 TEXT PRIMARY KEY,
      added_at INTEGER NOT NULL,
      reason   TEXT
    );

    -- v2.5.0: /greenban — users the bot ignores completely
    CREATE TABLE IF NOT EXISTS banned_users (
      user_id  TEXT PRIMARY KEY,
      added_at INTEGER NOT NULL,
      added_by TEXT,
      reason   TEXT
    );

    -- v2.5.0: a pool file may only be posted once its hash passed the current filter version.
    -- source_user_id lets /greenban purge what a banned user put in the pool.
    CREATE TABLE IF NOT EXISTS pool_scan (
      hash_md5       TEXT PRIMARY KEY,
      filter_version INTEGER NOT NULL,
      ts             INTEGER NOT NULL,
      source_user_id TEXT,
      ocr_text       TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_ps_user ON pool_scan(source_user_id);

    -- v2.5.1: one numbered row per block, shown as "Block #N" in the report so a false block can be named
    CREATE TABLE IF NOT EXISTS blocks (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      ts             INTEGER NOT NULL,
      hash_md5       TEXT,
      reason         TEXT,
      detail         TEXT,
      source_url     TEXT,
      source_user_id TEXT,
      channel_id     TEXT,
      ocr_text       TEXT,
      lifted         INTEGER NOT NULL DEFAULT 0
    );

    -- v2.7.0: images a human cleared with /greenunblock. The nudity models are skipped for these hashes (they are
    -- deterministic, so without this a lifted nudity block came straight back). The text layer still runs.
    CREATE TABLE IF NOT EXISTS hash_allow (
      hash_md5 TEXT PRIMARY KEY,
      added_at INTEGER NOT NULL,
      block_id INTEGER
    );

    -- v2.7.0: the filter queue (filter/queue.js). Downloaded images wait in medias/incoming until checked;
    -- only images that pass are moved into the pool. Survives restarts.
    CREATE TABLE IF NOT EXISTS filter_queue (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      ts             INTEGER NOT NULL,
      filepath       TEXT    NOT NULL,
      source_url     TEXT,
      source_user_id TEXT,
      message_id     TEXT,
      channel_id     TEXT,
      guild_id       TEXT,
      message_url    TEXT,
      posted_at      INTEGER,
      attempts       INTEGER NOT NULL DEFAULT 0,
      next_try       INTEGER NOT NULL,
      last_error     TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_fq_next ON filter_queue(next_try);

    -- v2.7.0: one row per finished queue item, for throughput/latency stats (pruned to 30 days)
    CREATE TABLE IF NOT EXISTS filter_queue_done (
      ts       INTEGER NOT NULL,
      waited   INTEGER NOT NULL,
      took     INTEGER NOT NULL,
      outcome  TEXT    NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_fqd_ts ON filter_queue_done(ts);
  `);
  // v2.7.0: both models' scores per decision (older rows keep only nsfwjs_json)
  const cols = db.prepare(`PRAGMA table_info(filter_log)`).all().map(c => c.name);
  if (!cols.includes('scores_json')) db.exec(`ALTER TABLE filter_log ADD COLUMN scores_json TEXT`);

  return db;
}

// auto-init on import
if (!db) initFilterDb();

// Prepared statements (cached after first init)
const stmts = {
  logInsert: () => db.prepare(`
    INSERT INTO filter_log (ts, filepath, hash_md5, decision, reason, nsfwjs_json, moondream_raw, source_url, scores_json)
    VALUES (@ts, @filepath, @hash_md5, @decision, @reason, @nsfwjs_json, @moondream_raw, @source_url, @scores_json)
  `),
  allowCheck:  () => db.prepare(`SELECT 1 FROM hash_allow WHERE hash_md5 = ?`),
  allowInsert: () => db.prepare(`INSERT OR REPLACE INTO hash_allow (hash_md5, added_at, block_id) VALUES (?, ?, ?)`),
  qInsert:  () => db.prepare(`INSERT INTO filter_queue (ts, filepath, source_url, source_user_id, message_id, channel_id, guild_id, message_url, posted_at, next_try)
                              VALUES (@ts, @filepath, @source_url, @source_user_id, @message_id, @channel_id, @guild_id, @message_url, @posted_at, @ts)`),
  qNext:    () => db.prepare(`SELECT * FROM filter_queue WHERE next_try <= ? ORDER BY next_try, id LIMIT 1`),
  qNextDue: () => db.prepare(`SELECT MIN(next_try) AS t FROM filter_queue`),
  qDelete:  () => db.prepare(`DELETE FROM filter_queue WHERE id = ?`),
  qGet:     () => db.prepare(`SELECT * FROM filter_queue WHERE id = ?`),
  qRetry:   () => db.prepare(`UPDATE filter_queue SET attempts = attempts + 1, next_try = ?, last_error = ? WHERE id = ?`),
  qStats:   () => db.prepare(`SELECT COUNT(*) AS depth, MIN(ts) AS oldest, SUM(next_try <= @now) AS due FROM filter_queue`),
  qAll:     () => db.prepare(`SELECT id, filepath FROM filter_queue`),
  qDone:    () => db.prepare(`INSERT INTO filter_queue_done (ts, waited, took, outcome) VALUES (?, ?, ?, ?)`),
  qDoneSince: () => db.prepare(`SELECT COUNT(*) AS n, AVG(waited) AS waited, AVG(took) AS took, MAX(waited) AS maxWaited,
                                SUM(outcome = 'passed') AS passed, SUM(outcome = 'blocked') AS blocked, SUM(outcome = 'dropped') AS dropped
                                FROM filter_queue_done WHERE ts >= ?`),
  qDonePrune: () => db.prepare(`DELETE FROM filter_queue_done WHERE ts < ?`),
  hashCheck:  () => db.prepare(`SELECT 1 FROM hash_blocklist WHERE hash_md5 = ?`),
  hashInsert: () => db.prepare(`INSERT OR IGNORE INTO hash_blocklist (hash_md5, added_at, reason) VALUES (?, ?, ?)`),
  hashDelete: () => db.prepare(`DELETE FROM hash_blocklist WHERE hash_md5 = ?`),
  banInsert:  () => db.prepare(`INSERT OR REPLACE INTO banned_users (user_id, added_at, added_by, reason) VALUES (?, ?, ?, ?)`),
  banDelete:  () => db.prepare(`DELETE FROM banned_users WHERE user_id = ?`),
  banAll:     () => db.prepare(`SELECT user_id, added_at, added_by, reason FROM banned_users ORDER BY added_at DESC`),
  scanGet:    () => db.prepare(`SELECT filter_version, source_user_id, ocr_text FROM pool_scan WHERE hash_md5 = ?`),
  scanPut:    () => db.prepare(`INSERT OR REPLACE INTO pool_scan (hash_md5, filter_version, ts, source_user_id, ocr_text) VALUES (?, ?, ?, ?, ?)`),
  scanByUser: () => db.prepare(`SELECT hash_md5 FROM pool_scan WHERE source_user_id = ?`),
  blockInsert: () => db.prepare(`INSERT INTO blocks (ts, hash_md5, reason, detail, source_url, source_user_id, channel_id, ocr_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  blockGet:    () => db.prepare(`SELECT * FROM blocks WHERE id = ?`),
  blockLift:   () => db.prepare(`UPDATE blocks SET lifted = 1 WHERE hash_md5 = ?`),
  firstSource: () => db.prepare(`SELECT source_url FROM filter_log WHERE filepath LIKE ? AND source_url IS NOT NULL ORDER BY ts ASC LIMIT 1`),
};

let _stmtCache = {};
function stmt(name) {
  if (!_stmtCache[name]) _stmtCache[name] = stmts[name]();
  return _stmtCache[name];
}

export function logFilterDecision({ filepath, hashMd5 = null, decision, reason = null, nsfwjsJson = null, moondreamRaw = null, sourceUrl = null, scoresJson = null }) {
  try {
    stmt('logInsert').run({
      scores_json:  scoresJson,
      ts:           Date.now(),
      filepath,
      hash_md5:     hashMd5,
      decision,
      reason,
      nsfwjs_json:  nsfwjsJson,
      moondream_raw: moondreamRaw,
      source_url:   sourceUrl,
    });
  } catch (e) {
    console.error('[filterDb] logFilterDecision failed:', e?.message || e);
  }
}

export function isHashBlocked(hashMd5) {
  try {
    return !!stmt('hashCheck').get(hashMd5);
  } catch (e) {
    console.error('[filterDb] isHashBlocked failed:', e?.message || e);
    return false;
  }
}

export function addToBlocklist(hashMd5, reason = null) {
  try {
    stmt('hashInsert').run(hashMd5, Date.now(), reason);
  } catch (e) {
    console.error('[filterDb] addToBlocklist failed:', e?.message || e);
  }
}

export function removeFromBlocklist(hashMd5) {
  try {
    stmt('hashDelete').run(hashMd5);
  } catch (e) {
    console.error('[filterDb] removeFromBlocklist failed:', e?.message || e);
  }
}

// ---------------------------------------------------------------------------
// Ban list (v2.5.0). Kept in memory as a Set — checked on every message, so no DB hit per message.
// ---------------------------------------------------------------------------
let _banned = null;
function bannedSet() {
  if (!_banned) {
    try { _banned = new Set(stmt('banAll').all().map(r => r.user_id)); }
    catch (e) { console.error('[filterDb] ban list load failed:', e?.message || e); _banned = new Set(); }
  }
  return _banned;
}

export function isBanned(userId) {
  return !!userId && bannedSet().has(String(userId));
}

export function banUser(userId, addedBy = null, reason = null) {
  stmt('banInsert').run(String(userId), Date.now(), addedBy ? String(addedBy) : null, reason);
  bannedSet().add(String(userId));
}

export function unbanUser(userId) {
  const r = stmt('banDelete').run(String(userId));
  bannedSet().delete(String(userId));
  return r.changes > 0;
}

export function listBans() {
  return stmt('banAll').all();
}

// ---------------------------------------------------------------------------
// Pool scan records (v2.5.0)
// ---------------------------------------------------------------------------
export function getScan(hashMd5) {
  try { return stmt('scanGet').get(hashMd5) ?? null; } catch { return null; }
}

export function recordScan(hashMd5, version, sourceUserId = null, ocrText = null) {
  try {
    // keep the original contributor if a later rescan doesn't know it
    const prev = getScan(hashMd5);
    stmt('scanPut').run(hashMd5, version, Date.now(), sourceUserId ?? prev?.source_user_id ?? null, ocrText ? String(ocrText).slice(0, 2000) : null);
  } catch (e) {
    console.error('[filterDb] recordScan failed:', e?.message || e);
  }
}

export function hashesFromUser(userId) {
  try { return stmt('scanByUser').all(String(userId)).map(r => r.hash_md5); } catch { return []; }
}

// Where a pool file originally came from (the save-time log row). Used by the sweep, which has no message.
export function firstSourceUrl(filename) {
  try { return stmt('firstSource').get(`%${filename}`)?.source_url ?? null; } catch { return null; }
}

// ---------------------------------------------------------------------------
// Numbered blocks (v2.5.1)
// ---------------------------------------------------------------------------
export function recordBlock({ hashMd5 = null, reason = null, detail = null, sourceUrl = null, sourceUserId = null, channelId = null, ocrText = null }) {
  try {
    return Number(stmt('blockInsert').run(Date.now(), hashMd5, reason, detail, sourceUrl, sourceUserId, channelId,
      ocrText ? String(ocrText).slice(0, 2000) : null).lastInsertRowid);
  } catch (e) {
    console.error('[filterDb] recordBlock failed:', e?.message || e);
    return null;
  }
}

export function getBlock(id) {
  try { return stmt('blockGet').get(Number(id)) ?? null; } catch { return null; }
}

// Lift a block: the hash leaves the blocklist AND (v2.7.0) is allowlisted, so the nudity models don't simply
// block it again the next time it is posted. Child-abuse blocks (csam_text, vision_minors, photodna, sale ads)
// can't be lifted by hash at all — returns { refused: true } for those.
export const UNLIFTABLE_REASONS = new Set(['csam_text', 'vision_minors', 'photodna_match']);
export function liftBlock(id) {
  const b = getBlock(id);
  if (!b) return null;
  if (UNLIFTABLE_REASONS.has(b.reason)) return { ...b, refused: true };
  if (b.hash_md5) {
    removeFromBlocklist(b.hash_md5);
    stmt('blockLift').run(b.hash_md5);
    stmt('allowInsert').run(b.hash_md5, Date.now(), b.id);
  }
  return b;
}

export function isHashAllowed(hashMd5) {
  try { return !!hashMd5 && !!stmt('allowCheck').get(hashMd5); } catch { return false; }
}

// ---------------------------------------------------------------------------
// Filter queue (v2.7.0) — used by filter/queue.js
// ---------------------------------------------------------------------------
export const queueDb = {
  insert: (row) => Number(stmt('qInsert').run({
    ts: Date.now(), source_url: null, source_user_id: null, message_id: null, channel_id: null,
    guild_id: null, message_url: null, posted_at: null, ...row,
  }).lastInsertRowid),
  next:    (now = Date.now()) => stmt('qNext').get(now) ?? null,
  nextDue: () => stmt('qNextDue').get()?.t ?? null,
  remove:  (id) => stmt('qDelete').run(id),
  get:     (id) => stmt('qGet').get(id) ?? null,
  retry:   (id, nextTry, err) => stmt('qRetry').run(nextTry, err ? String(err).slice(0, 300) : null, id),
  stats:   (now = Date.now()) => { const r = stmt('qStats').get({ now }); return { depth: r.depth, oldest: r.oldest, due: r.due ?? 0 }; },
  all:     () => stmt('qAll').all(),
  done:    (waited, took, outcome) => stmt('qDone').run(Date.now(), waited, took, outcome),
  doneSince: (ts) => stmt('qDoneSince').get(ts),
  pruneDone: (before) => stmt('qDonePrune').run(before),
};
