// filter/queue.js — v2.7.0
// The image filter runs from a queue instead of inline. Why: the filter is allowed to be slow (two nudity models
// over up to 8 frames each, plus OCR), and one image at a time keeps bot-01's CPU predictable.
//
//   imageCollector downloads → medias/incoming/<file> + a filter_queue row → returns at once
//   one worker, oldest first → runSaveFilter → pass: moved into medias/pool   block: deleted (+ report)
//                                            → can't judge yet: retried with backoff, dropped after N tries
//
// Nothing in medias/incoming is ever posted: only medias/pool is, and a file reaches it only by passing.
// Restart-safe: rows and files survive; on start, rows without a file and files without a row are cleaned up.
// One "lane": the queue worker and the pool sweep (imagePool.js) never run the models at the same time, and the
// sweep yields whenever the queue has work.
//
// Health: an hourly journal line `[filter-queue] depth=… oldest=… last 1h: …`, and a ping in the filter report
// channel if the queue is FILTER_QUEUE_ALERT_DEPTH deep or its oldest item has waited FILTER_QUEUE_ALERT_AGE_MS
// (again at most every 6 h while it lasts, and once when it clears).

import { rename, unlink, readdir, mkdir, copyFile } from 'fs/promises';
import path from 'path';

import {
  FILTER_QUEUE_ROOT,
  FILTER_QUEUE_MAX,
  FILTER_QUEUE_ALERT_DEPTH,
  FILTER_QUEUE_ALERT_AGE_MS,
  FILTER_QUEUE_MAX_ATTEMPTS,
  FILTER_REPORT_CHANNEL,
  IMAGE_POOL_ROOT,
} from '../src/shared/constants.js';
import { queueDb } from './filterDb.js';
import { getClient } from './filterClient.js';

// ---------------------------------------------------------------------------
// The lane: one model run at a time, queue first.
// ---------------------------------------------------------------------------
let laneTail = Promise.resolve();
export function withLane(fn) {
  const run = laneTail.then(fn, fn);
  laneTail = run.catch(() => {});
  return run;
}
export function queueHasWork() {
  try { return queueDb.stats().due > 0; } catch { return false; }
}

// ---------------------------------------------------------------------------
// Enqueue
// ---------------------------------------------------------------------------
let wake = null;   // resolves the worker's idle wait

export async function ensureQueueDir() {
  await mkdir(FILTER_QUEUE_ROOT, { recursive: true });
}

// filepath must already be inside FILTER_QUEUE_ROOT. Returns the queue id, or null if the queue is full
// (then the file is deleted: better to miss one meme than to fill the disk).
export async function enqueue(filepath, meta = {}) {
  const { depth } = queueDb.stats();
  if (depth >= FILTER_QUEUE_MAX) {
    await unlink(filepath).catch(() => {});
    console.warn(`[filter-queue] FULL (${depth} ≥ ${FILTER_QUEUE_MAX}) — skipped ${path.basename(filepath)}`);
    return null;
  }
  const id = queueDb.insert({ filepath, ...meta });
  wake?.();
  return id;
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------
export const backoffMs = (attempts) => Math.min(60_000 * 2 ** attempts, 6 * 3600_000);   // 1, 2, 4 … min, ≤ 6 h
const OUTAGE_AFTER = 3;           // this many items in a row that couldn't be judged = the model is down
const OUTAGE_PAUSE_MS = 5 * 60_000;

let deps = null;          // { runSaveFilter, onPassed, onSaleAd } — injected by startFilterQueue (and tests)
let running = false;
let stopping = false;
let failsInARow = 0;
let pausedUntil = 0;

async function idle(ms) {
  await new Promise(resolve => {
    const t = setTimeout(resolve, Math.max(250, ms));
    wake = () => { clearTimeout(t); resolve(); };
  });
  wake = null;
}

async function moveIntoPool(filepath) {
  await mkdir(IMAGE_POOL_ROOT, { recursive: true });
  const dest = path.join(IMAGE_POOL_ROOT, path.basename(filepath));
  try {
    await rename(filepath, dest);
  } catch (e) {
    if (e?.code !== 'EXDEV') throw e;
    await copyFile(filepath, dest);   // different filesystem: copy, then remove the original
    await unlink(filepath);
  }
  return dest;
}

// One item. Exported for tests.
export async function processOne(row, now = Date.now()) {
  const started = Date.now();
  const ctx = {
    sourceUserId: row.source_user_id, messageUrl: row.message_url, channelId: row.channel_id, postedAt: row.posted_at,
  };
  const v = await withLane(() => deps.runSaveFilter(row.filepath, row.source_url, ctx))
    .catch(e => ({ ok: false, retry: true, reason: `filter_crash: ${e?.message || e}` }));
  const took = Date.now() - started;
  const waited = started - row.ts;

  if (v.ok) {
    failsInARow = 0;
    let dest;
    try {
      dest = await moveIntoPool(row.filepath);
    } catch (e) {
      // file vanished or disk error: nothing to keep
      console.error(`[filter-queue] could not move ${path.basename(row.filepath)} into the pool:`, e?.message || e);
      queueDb.remove(row.id);
      queueDb.done(waited, took, 'dropped');
      return 'dropped';
    }
    queueDb.remove(row.id);
    queueDb.done(waited, took, 'passed');
    console.log(`IMAGE: kept ${path.basename(dest)} (waited ${Math.round(waited / 1000)} s, checked in ${(took / 1000).toFixed(1)} s)`);
    await deps.onPassed?.(dest).catch?.(() => {});
    return 'passed';
  }

  if (v.retry) {
    if (++failsInARow >= OUTAGE_AFTER) {
      pausedUntil = now + OUTAGE_PAUSE_MS;
      console.warn(`[filter-queue] ${failsInARow} items in a row couldn't be judged (${v.reason}) — pausing 5 min`);
    }
    if (row.attempts + 1 >= FILTER_QUEUE_MAX_ATTEMPTS) {
      await unlink(row.filepath).catch(() => {});
      queueDb.remove(row.id);
      queueDb.done(waited, took, 'dropped');
      console.warn(`[filter-queue] dropped ${path.basename(row.filepath)} after ${row.attempts + 1} tries (${v.reason}) — fail closed`);
      return 'dropped';
    }
    queueDb.retry(row.id, now + backoffMs(row.attempts), v.reason);
    return 'retry';
  }

  failsInARow = 0;
  await unlink(row.filepath).catch(() => {});
  queueDb.remove(row.id);
  queueDb.done(waited, took, 'blocked');
  console.log(`IMAGE: not kept ${path.basename(row.filepath)} (${v.reason})`);
  if (v.saleAd) await deps.onSaleAd?.(row, v).catch(e => console.error('[filter-queue] sale-ad handling failed:', e?.message || e));
  return 'blocked';
}

async function loop() {
  while (!stopping) {
    try {
      const now = Date.now();
      if (now < pausedUntil) { await idle(pausedUntil - now); failsInARow = 0; continue; }
      const row = queueDb.next(now);
      if (!row) {
        const due = queueDb.nextDue();
        await idle(due ? due - now : 60_000);
        continue;
      }
      await processOne(row);
    } catch (e) {
      console.error('[filter-queue] worker error:', e?.message || e);
      await idle(10_000);
    }
  }
}

// Rows whose file is gone are deleted; files in the queue dir that no row points at are deleted.
export async function recoverQueue() {
  await ensureQueueDir();
  const rows = queueDb.all();
  const known = new Set(rows.map(r => path.basename(r.filepath)));
  let files = [];
  try { files = await readdir(FILTER_QUEUE_ROOT); } catch { /* empty */ }
  const present = new Set(files);
  let rowsGone = 0, orphans = 0;
  for (const r of rows) if (!present.has(path.basename(r.filepath))) { queueDb.remove(r.id); rowsGone++; }
  for (const f of files) if (!known.has(f)) { await unlink(path.join(FILTER_QUEUE_ROOT, f)).catch(() => {}); orphans++; }
  if (rowsGone || orphans) console.log(`[filter-queue] recovery: ${rowsGone} row(s) without a file, ${orphans} orphan file(s) removed`);
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------
const fmtAge = (ms) => ms >= 3600_000 ? `${(ms / 3600_000).toFixed(1)} h` : `${Math.round(ms / 60_000)} min`;

export function queueStatus(now = Date.now()) {
  const s = queueDb.stats(now);
  const h = queueDb.doneSince(now - 3600_000);
  const d = queueDb.doneSince(now - 86400_000);
  return { ...s, oldestAgeMs: s.oldest ? now - s.oldest : 0, lastHour: h, lastDay: d };
}

let alerting = false;
let lastAlert = 0;
async function postToReports(content) {
  const ch = getClient()?.channels?.cache?.get(FILTER_REPORT_CHANNEL);
  if (!ch) return console.warn('[filter-queue] report channel unavailable:', content);
  await ch.send({ content, allowedMentions: { parse: [] } }).catch(e => console.error('[filter-queue] alert send failed:', e?.message || e));
}

export async function checkHealth(now = Date.now()) {
  const st = queueStatus(now);
  const bad = st.depth >= FILTER_QUEUE_ALERT_DEPTH || st.oldestAgeMs >= FILTER_QUEUE_ALERT_AGE_MS;
  const line = `depth ${st.depth}, oldest waiting ${fmtAge(st.oldestAgeMs)}; last 24 h: ${st.lastDay.n} checked `
    + `(${st.lastDay.passed ?? 0} kept, ${st.lastDay.blocked ?? 0} blocked, ${st.lastDay.dropped ?? 0} dropped), `
    + `avg ${((st.lastDay.took ?? 0) / 1000).toFixed(1)} s each`;
  if (bad && (!alerting || now - lastAlert >= 6 * 3600_000)) {
    alerting = true; lastAlert = now;
    await postToReports(`**[CONTENT FILTER]** ⚠️ Filter queue is backing up — ${line}. Images still aren't posted until checked; `
      + `check \`journalctl -u greenbot | grep filter-queue\` on bot-01 (Ollama down? CPU starved?).`);
  } else if (!bad && alerting) {
    alerting = false;
    await postToReports(`**[CONTENT FILTER]** ✅ Filter queue back to normal — ${line}.`);
  }
  return { bad, line };
}

function logHourly() {
  const st = queueStatus();
  const h = st.lastHour;
  console.log(`[filter-queue] depth=${st.depth} due=${st.due} oldest=${fmtAge(st.oldestAgeMs)} last 1h: ${h.n} checked `
    + `(kept ${h.passed ?? 0}, blocked ${h.blocked ?? 0}, dropped ${h.dropped ?? 0}) avg wait ${Math.round((h.waited ?? 0) / 1000)} s `
    + `max wait ${Math.round((h.maxWaited ?? 0) / 1000)} s avg check ${((h.took ?? 0) / 1000).toFixed(1)} s`);
  queueDb.pruneDone(Date.now() - 30 * 86400_000);
}

// ---------------------------------------------------------------------------
// Start / stop
// ---------------------------------------------------------------------------
export async function startFilterQueue(injected) {
  if (running) return;
  deps = injected;
  running = true; stopping = false;
  await recoverQueue();
  const st = queueDb.stats();
  console.log(`[filter-queue] started — ${st.depth} waiting`);
  loop().finally(() => { running = false; });
  setInterval(() => checkHealth().catch(() => {}), 60_000).unref();
  setInterval(logHourly, 3600_000).unref();
}

export function stopFilterQueue() {
  stopping = true;
  wake?.();
}

// tests only
export function _setDeps(d) { deps = d; failsInARow = 0; pausedUntil = 0; }
