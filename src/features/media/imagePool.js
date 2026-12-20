import { promises as fs } from 'fs';
import { readFile, unlink } from 'fs/promises';
import { createHash } from 'crypto';
import path from 'path';
import { IMAGE_POOL_ROOT, IMAGE_POOL_MAX_FILES } from '../../shared/constants.js';
import { ensureDir } from '../user/userMemory.js'; // We can reuse this helper
import { isHashBlocked, logFilterDecision, getScan, firstSourceUrl } from '../../../filter/filterDb.js';
import { runSaveFilter, FILTER_VERSION } from '../../../filter/contentFilter.js';
import { withLane, queueHasWork } from '../../../filter/queue.js';

// Pool filenames are random and never rewritten, so a file's hash never changes — cache it.
const hashCache = new Map();
async function hashOf(filepath) {
  const key = path.basename(filepath);
  if (!hashCache.has(key)) hashCache.set(key, createHash('md5').update(await readFile(filepath)).digest('hex'));
  return hashCache.get(key);
}
const passedCurrentFilter = (md5) => (getScan(md5)?.filter_version ?? 0) >= FILTER_VERSION;

export async function getPoolFiles() {
  try {
    await ensureDir(IMAGE_POOL_ROOT);
    return await fs.readdir(IMAGE_POOL_ROOT);
  } catch {
    return [];
  }
}

// v2.5.0: only files that passed the CURRENT filter version are ever posted. Files saved before the text layer
// existed wait for the background sweep (startPoolSweep) — until then they simply aren't candidates.
export async function getRandomImage() {
  const files = await getPoolFiles();
  if (files.length === 0) return null;

  const shuffled = [...files].sort(() => Math.random() - 0.5);
  for (const name of shuffled) {
    const filepath = path.join(IMAGE_POOL_ROOT, name);
    try {
      const md5 = await hashOf(filepath);
      if (isHashBlocked(md5)) {
        await unlink(filepath).catch(() => {});
        hashCache.delete(name);
        logFilterDecision({ filepath, hashMd5: md5, decision: 'blocked_post', reason: 'hash_blocklist' });
        console.log(`[filter] post-time hash block: deleted ${name}`);
        continue;
      }
      if (passedCurrentFilter(md5)) return filepath;
    } catch {
      hashCache.delete(name);
      continue; // file disappeared (race with prunePool) — try next
    }
  }
  return null; // nothing cleared yet
}

// Background re-check of every pool file that hasn't passed the current filter. One file at a time, in the same
// lane as the filter queue (v2.7.0), and it stops the pass whenever new images are waiting — those come first.
// Also stops (retries later) if the models are unavailable.
let sweeping = false;
export async function sweepPool() {
  if (sweeping) return;
  sweeping = true;
  let checked = 0, removed = 0, failsInARow = 0, yielded = false;
  try {
    for (const name of await getPoolFiles()) {
      const filepath = path.join(IMAGE_POOL_ROOT, name);
      let md5;
      try { md5 = await hashOf(filepath); } catch { continue; }
      if (passedCurrentFilter(md5)) continue;
      if (queueHasWork()) { yielded = true; break; }
      const v = await withLane(() => runSaveFilter(filepath, firstSourceUrl(name), { isPostTime: true }))
        .catch(e => ({ ok: false, retry: true, reason: e?.message }));
      checked++;
      if (v.ok) { failsInARow = 0; continue; }
      if (v.retry) {
        // one bad file used to stall the whole sweep (v2.5.1: 134 passes stuck on one GIF); pause only when
        // the model fails several files in a row, i.e. it's actually down
        if (++failsInARow >= 3) { console.warn(`[pool-sweep] vision model unavailable — pausing (${v.reason})`); break; }
        continue;
      }
      failsInARow = 0;
      await unlink(filepath).catch(() => {});
      hashCache.delete(name);
      removed++;
      console.log(`[pool-sweep] removed ${name} (${v.reason})`);
    }
  } finally {
    sweeping = false;
    if (checked) console.log(`[pool-sweep] pass done: ${checked} checked, ${removed} removed${yielded ? ' (paused for the queue)' : ''}`);
  }
}

export function startPoolSweep() {
  const every = Number(process.env.POOL_SWEEP_INTERVAL_MS ?? 10 * 60 * 1000);
  setTimeout(() => sweepPool().catch(() => {}), 30_000); // let the bot settle first
  setInterval(() => sweepPool().catch(() => {}), every).unref();
}

export async function prunePool() {
  const files = await getPoolFiles();
  if (files.length > IMAGE_POOL_MAX_FILES) {
    console.log(`Pruning image pool (size ${files.length} > max ${IMAGE_POOL_MAX_FILES})...`);
    const filesWithStats = await Promise.all(
      files.map(async (file) => ({
        name: file,
        path: path.join(IMAGE_POOL_ROOT, file),
        stats: await fs.stat(path.join(IMAGE_POOL_ROOT, file)),
      }))
    );
    // delete the oldest first
    filesWithStats.sort((a, b) => a.stats.birthtimeMs - b.stats.birthtimeMs);
    const toDelete = filesWithStats.slice(0, files.length - IMAGE_POOL_MAX_FILES);
    for (const file of toDelete) {
      try {
        await fs.unlink(file.path);
        console.log(`Pruned: ${file.name}`);
      } catch (e) {
        console.error(`Failed to prune ${file.name}:`, e);
      }
    }
  }
}
