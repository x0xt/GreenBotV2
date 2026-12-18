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
  `);

  return db;
}

// auto-init on import
if (!db) initFilterDb();

// Prepared statements (cached after first init)
const stmts = {
  logInsert: () => db.prepare(`
    INSERT INTO filter_log (ts, filepath, hash_md5, decision, reason, nsfwjs_json, moondream_raw, source_url)
    VALUES (@ts, @filepath, @hash_md5, @decision, @reason, @nsfwjs_json, @moondream_raw, @source_url)
  `),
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

export function logFilterDecision({ filepath, hashMd5 = null, decision, reason = null, nsfwjsJson = null, moondreamRaw = null, sourceUrl = null }) {
  try {
    stmt('logInsert').run({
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

// Lift a block: the hash leaves the blocklist so the image can be saved/posted again.
export function liftBlock(id) {
  const b = getBlock(id);
  if (!b) return null;
  if (b.hash_md5) { removeFromBlocklist(b.hash_md5); stmt('blockLift').run(b.hash_md5); }
  return b;
}
