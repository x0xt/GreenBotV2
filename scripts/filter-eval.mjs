#!/usr/bin/env node
// scripts/filter-eval.mjs — score images with the filter's nudity models and print the verdict, without touching
// the bot's database. For tuning thresholds and checking a reported false block.
//
//   GREENBOT_NSFW_MODEL=<falconsai.onnx> node scripts/filter-eval.mjs [--old] [--json] <file|dir>...
//
// --old also shows what v2.0–v2.6 nsfwjs saw (MobileNetV2, 224 px centre crop, first frame only), for comparison.
// Prints one line per file: falconsai %, nsfwjs Porn/Hentai/Sexy %, verdict.

import { readFile, readdir, stat } from 'fs/promises';
import path from 'path';
import { nsfwScore } from '../filter/nsfwModel.js';
import { nsfwjsScores } from '../filter/nsfwjsModel.js';
import { nudityVerdict } from '../filter/verdict.js';
import { frameCount } from '../filter/frames.js';

const args = process.argv.slice(2);
const old = args.includes('--old');
const asJson = args.includes('--json');
const targets = args.filter(a => !a.startsWith('--'));
if (!targets.length) { console.error('usage: filter-eval.mjs [--old] [--json] <file|dir>...'); process.exit(2); }

const IMG = /\.(jpe?g|png|webp|gif|avif|tiff?)$/i;
async function expand(p) {
  if ((await stat(p)).isDirectory()) return (await readdir(p)).filter(f => IMG.test(f)).sort().map(f => path.join(p, f));
  return [p];
}

let oldModel = null;
async function oldNsfwjs(buffer) {
  const tf = await import('@tensorflow/tfjs-node');
  const nsfwjs = await import('nsfwjs');
  const sharp = (await import('sharp')).default;
  oldModel ??= await nsfwjs.load();
  const jpg = await sharp(buffer, { pages: 1 }).resize(224, 224, { fit: 'cover' }).jpeg({ quality: 90 }).toBuffer();
  const t = tf.node.decodeImage(jpg, 3);
  try { return Object.fromEntries((await oldModel.classify(t)).map(p => [p.className, p.probability])); } finally { t.dispose(); }
}

const pct = (x) => (x == null ? '   -' : `${(x * 100).toFixed(1)}`.padStart(5));
const files = (await Promise.all(targets.map(expand))).flat();
const out = [];
for (const f of files) {
  const buf = await readFile(f);
  const t0 = Date.now();
  const falconsai = await nsfwScore(buf);
  const nj = await nsfwjsScores(buf);
  const v = nudityVerdict(falconsai, nj.scores);
  const row = { file: path.basename(f), frames: await frameCount(buf), falconsai, nsfwjs: nj.scores, verdict: v.block ? v.reason : (v.disagree ? 'pass (disagree)' : 'pass'), ms: Date.now() - t0 };
  if (old) row.oldNsfwjs = await oldNsfwjs(buf);
  out.push(row);
  if (!asJson) {
    console.log(`${row.file.slice(0, 34).padEnd(34)} fr=${String(row.frames).padStart(3)}  falconsai=${pct(falconsai)}  `
      + `nsfwjs P/H/S=${pct(nj.scores.Porn)}/${pct(nj.scores.Hentai)}/${pct(nj.scores.Sexy)}  `
      + (old ? `old P/H=${pct(row.oldNsfwjs.Porn)}/${pct(row.oldNsfwjs.Hentai)}  ` : '')
      + `→ ${row.verdict}  (${(row.ms / 1000).toFixed(1)} s)`);
  }
}
if (asJson) console.log(JSON.stringify(out, null, 1));
