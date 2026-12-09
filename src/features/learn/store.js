// One JSON file: knob scores (server + per person) and word counts. Written atomically at most once a minute.
import fs from 'fs';
import { STATE_PATH } from './config.js';

const EMPTY = () => ({ v: 1, knobs: { global: {}, users: {} }, topics: { global: { total: 0, words: {} }, users: {} } });

let state = null;
let dirty = false;

export function getState() {
  if (state) return state;
  try {
    state = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    if (state?.v !== 1) state = EMPTY();
  } catch {
    state = EMPTY();
  }
  return state;
}

export function markDirty() { dirty = true; }

export function flush() {
  if (!dirty || !state) return;
  dirty = false;
  const tmp = `${STATE_PATH}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, STATE_PATH);
  } catch (e) {
    dirty = true;
    console.error('LEARN ERR (save):', e?.message || e);
  }
}

setInterval(flush, 60_000).unref();
// Flush on shutdown. Module imports run before src/index.js registers its own SIGINT/SIGTERM exit handler, so this
// listener fires first; it only saves, index.js still does the exit.
process.once('beforeExit', flush);
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, flush);
