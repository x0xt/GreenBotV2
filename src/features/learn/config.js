// learn/ — GreenBot learns, per person, what lands (2026-12-09). Everything lives in this folder; the rest of the bot
// only calls index.js, and every call falls back to the old behaviour when learn is off or broken.
//
// Unplug, no redeploy:   touch $DATA_DIR/learn.off   (as the greenbot user; picked up within 10 s)
// Plug back in:          rm $DATA_DIR/learn.off
// Off at boot:           LEARN_ENABLED=0 in the environment
// Breaker:               5 errors in a row inside learn → it switches itself off until restart (logged "LEARN: breaker").

import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../../shared/constants.js';

export const LEARN_DIR = DATA_DIR;
export const STATE_PATH = path.join(LEARN_DIR, 'learn.json');
export const OFF_FLAG = path.join(LEARN_DIR, 'learn.off');

// A reply is scored once, this long after it was sent.
export const SETTLE_MS = 10 * 60 * 1000;
// A laugh from the person he answered counts only this soon after his reply.
export const LAUGH_WINDOW_MS = 3 * 60 * 1000;
// A reply to him that is just telling him off is not a hit (v2.4.0). Before this, "stfu" counted the same as a laugh.
export const DISMISS_RE = /^\W*(stfu|shut ?up|shut the fuck up|nobody asked|no one asked|who asked|bad bot|kys|go away|fuck off|stop|no|nah|ok+|k+|what|wtf|huh|\?+|cringe|unfunny|not funny|ratio|L)(\s+(greenbot|bot|bro|dude|man))?\W*$/i;
export const LAUGH_RE = /\b(lmao+|lmfao+|lol+|haha+|ha ha|kek|dead|im dead|i'm dead|bro+)\b|💀|😭|😂|🤣/i;

// How much the person's own record counts against the server-wide one (pseudo-replies of server average).
export const USER_PRIOR_WEIGHT = 8;
// How hard winners are leaned on: weight = base × exp(SHARPNESS × (mean − 0.5)). 0 = never learn.
export const SHARPNESS = 4;

// Topic hook: a person needs this many words seen before their distinctive words are used.
export const TOPIC_MIN_USER_WORDS = 200;
export const TOPIC_MIN_COUNT = 4;
export const TOPIC_USER_VOCAB = 200;
export const TOPIC_GLOBAL_VOCAB = 6000;

const BREAKER_LIMIT = 5;
let failures = 0;
let broken = false;
let flagCache = { at: 0, off: false };

export function enabled() {
  if (broken) return false;
  if (process.env.LEARN_ENABLED === '0') return false;
  const now = Date.now();
  if (now - flagCache.at > 10_000) flagCache = { at: now, off: fs.existsSync(OFF_FLAG) };
  return !flagCache.off;
}

export function ok() { failures = 0; }

export function fail(where, e) {
  failures++;
  console.error(`LEARN ERR (${where}):`, e?.message || e);
  if (failures >= BREAKER_LIMIT && !broken) {
    broken = true;
    console.error(`LEARN: breaker — ${BREAKER_LIMIT} errors in a row, learn is OFF until restart; bot runs as before`);
  }
}
