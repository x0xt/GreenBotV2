// filter/queue.js against a throwaway data dir: pass/block/retry/drop, restart recovery, the size cap.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readdir, rm, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import os from 'os';
import path from 'path';

let tmp, Q, DB, C;
before(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'gb-queue-'));
  process.chdir(tmp);                      // constants resolve ./medias/... against the cwd
  process.env.DATA_DIR = path.join(tmp, 'data');
  process.env.FILTER_QUEUE_MAX = '5';
  C = await import('../src/shared/constants.js');
  DB = await import('../filter/filterDb.js');
  Q = await import('../filter/queue.js');
  await Q.ensureQueueDir();
});
after(async () => { await rm(tmp, { recursive: true, force: true }); });

async function queued(name, meta = {}) {
  const fp = path.join(C.FILTER_QUEUE_ROOT, name);
  await writeFile(fp, 'x');
  const id = await Q.enqueue(fp, meta);
  return DB.queueDb.get(id);
}
const rowById = (id) => DB.queueDb.get(id) ?? undefined;
const clear = () => { for (const r of DB.queueDb.all()) DB.queueDb.remove(r.id); };

test('passed image moves into the pool and leaves the queue', async () => {
  clear();
  const seen = [];
  Q._setDeps({ runSaveFilter: async () => ({ ok: true }), onPassed: async (p) => seen.push(p) });
  const row = await queued('a.webp');
  assert.equal(await Q.processOne(row), 'passed');
  assert.ok(existsSync(path.join(C.IMAGE_POOL_ROOT, 'a.webp')));
  assert.ok(!existsSync(path.join(C.FILTER_QUEUE_ROOT, 'a.webp')));
  assert.equal(rowById(row.id), undefined);
  assert.equal(seen.length, 1);
});

test('blocked image is deleted, never reaches the pool', async () => {
  clear();
  Q._setDeps({ runSaveFilter: async () => ({ ok: false, reason: 'nsfw_model' }) });
  const row = await queued('b.webp');
  assert.equal(await Q.processOne(row), 'blocked');
  assert.ok(!existsSync(path.join(C.IMAGE_POOL_ROOT, 'b.webp')));
  assert.ok(!existsSync(path.join(C.FILTER_QUEUE_ROOT, 'b.webp')));
});

test('sale ad hands the queue row to onSaleAd (for the ban)', async () => {
  clear();
  let got = null;
  Q._setDeps({ runSaveFilter: async () => ({ ok: false, saleAd: true, reason: 'csam_text' }), onSaleAd: async (r) => { got = r; } });
  const row = await queued('c.webp', { source_user_id: '42', message_id: '7', channel_id: '9' });
  await Q.processOne(row);
  assert.equal(got.source_user_id, '42');
  assert.equal(got.message_id, '7');
});

test('unjudgeable image is retried with backoff, then dropped (fail closed)', async () => {
  clear();
  Q._setDeps({ runSaveFilter: async () => ({ ok: false, retry: true, reason: 'ocr_unavailable' }) });
  const row = await queued('d.webp');
  const now = Date.now();
  assert.equal(await Q.processOne(row, now), 'retry');
  const r1 = rowById(row.id);
  assert.equal(r1.attempts, 1);
  assert.equal(r1.next_try, now + Q.backoffMs(0));
  assert.equal(r1.last_error, 'ocr_unavailable');
  // jump to the last allowed attempt
  let r = { ...r1, attempts: C.FILTER_QUEUE_MAX_ATTEMPTS - 1 };
  Q._setDeps({ runSaveFilter: async () => ({ ok: false, retry: true, reason: 'ocr_unavailable' }) });
  assert.equal(await Q.processOne(r), 'dropped');
  assert.equal(rowById(row.id), undefined);
  assert.ok(!existsSync(path.join(C.FILTER_QUEUE_ROOT, 'd.webp')));
  assert.ok(!existsSync(path.join(C.IMAGE_POOL_ROOT, 'd.webp')));
});

test('a filter crash counts as "retry", not as a pass', async () => {
  clear();
  Q._setDeps({ runSaveFilter: async () => { throw new Error('boom'); } });
  const row = await queued('e.webp');
  assert.equal(await Q.processOne(row), 'retry');
  assert.ok(!existsSync(path.join(C.IMAGE_POOL_ROOT, 'e.webp')));
});

test('backoff grows and is capped at 6 h', () => {
  assert.equal(Q.backoffMs(0), 60_000);
  assert.equal(Q.backoffMs(3), 8 * 60_000);
  assert.equal(Q.backoffMs(30), 6 * 3600_000);
});

test('restart recovery: rows without files and files without rows are removed', async () => {
  clear();
  const fp = path.join(C.FILTER_QUEUE_ROOT, 'ghost.webp');
  DB.queueDb.insert({ filepath: fp });                         // row, no file
  await writeFile(path.join(C.FILTER_QUEUE_ROOT, 'orphan.webp'), 'x');   // file, no row
  const keep = await queued('keep.webp');
  await Q.recoverQueue();
  const left = DB.queueDb.all().map(r => path.basename(r.filepath));
  assert.deepEqual(left, ['keep.webp']);
  assert.deepEqual((await readdir(C.FILTER_QUEUE_ROOT)).sort(), ['keep.webp']);
  DB.queueDb.remove(keep.id);
});

test('queue full: new images are skipped and deleted', async () => {
  clear();
  for (let i = 0; i < 5; i++) await queued(`f${i}.webp`);
  const fp = path.join(C.FILTER_QUEUE_ROOT, 'overflow.webp');
  await writeFile(fp, 'x');
  assert.equal(await Q.enqueue(fp), null);
  assert.ok(!existsSync(fp));
  clear();
});

test('withLane runs one job at a time, in order', async () => {
  const log = [];
  const job = (n, ms) => () => new Promise(r => setTimeout(() => { log.push(n); r(n); }, ms));
  await Promise.all([Q.withLane(job(1, 30)), Q.withLane(job(2, 1)), Q.withLane(job(3, 1))]);
  assert.deepEqual(log, [1, 2, 3]);
});

test('lifting a block allowlists the hash; child-abuse blocks cannot be lifted', () => {
  const id = DB.recordBlock({ hashMd5: 'aa'.repeat(16), reason: 'nsfw_model' });
  assert.ok(!DB.isHashAllowed('aa'.repeat(16)));
  assert.ok(DB.liftBlock(id));
  assert.ok(DB.isHashAllowed('aa'.repeat(16)));
  const bad = DB.recordBlock({ hashMd5: 'bb'.repeat(16), reason: 'csam_text' });
  DB.addToBlocklist('bb'.repeat(16), 'csam_text');
  assert.equal(DB.liftBlock(bad).refused, true);
  assert.ok(DB.isHashBlocked('bb'.repeat(16)));
  assert.ok(!DB.isHashAllowed('bb'.repeat(16)));
});
