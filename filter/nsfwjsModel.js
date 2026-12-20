// filter/nsfwjsModel.js — v2.7.0
// nsfwjs, run the way its model was trained to be used. Second opinion next to the Falconsai model
// (filter/nsfwModel.js); see filter/verdict.js for how the two are combined.
//
// What changed from v2.0–v2.6 (where nsfwjs blocked memes as porn, Blocks #1–#9):
//   - model:  InceptionV3 (299 px, the most accurate of the three nsfwjs ships) instead of MobileNetV2 (224 px)
//   - input:  the whole picture squeezed to the model's size, like the training data, instead of a centre crop
//             (`fit: cover` cut the edges off; on a wide GIF that is most of the picture)
//   - frames: up to FILTER_FRAMES (8) evenly spaced frames of a GIF/animated WebP instead of only the first,
//             with the worst score of each class kept
//   - alpha:  transparent pixels flattened onto white (they used to decode as black)
// Speed is not a goal here: the filter runs from a queue (filter/queue.js), so ~1 s per frame is fine.

import * as tf from '@tensorflow/tfjs-node';   // must load before nsfwjs: registers the native backend
import * as nsfwjs from 'nsfwjs';
import sharp from 'sharp';
import { pickFrames, frameCount, FILTER_FRAMES } from './frames.js';

export const NSFWJS_MODEL  = 'InceptionV3';
export const NSFWJS_SIZE   = 299;
const CLASSES = ['Drawing', 'Hentai', 'Neutral', 'Porn', 'Sexy'];

let _model = null;
async function model() {
  if (!_model) {
    _model = await nsfwjs.load(NSFWJS_MODEL, { size: NSFWJS_SIZE });   // bundled in the npm package, no download
    console.log(`[filter] nsfwjs ${NSFWJS_MODEL} loaded`);
  }
  return _model;
}

async function frameTensor(buffer, page) {
  const { data, info } = await sharp(buffer, { page })
    .rotate()
    .flatten({ background: '#ffffff' })
    .resize(NSFWJS_SIZE, NSFWJS_SIZE, { fit: 'fill', kernel: 'cubic' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return tf.tensor3d(new Uint8Array(data), [info.height, info.width, 3], 'int32');
}

// Returns { scores: {Porn, Hentai, Sexy, Neutral, Drawing} (worst over the frames), frames: n checked, model }.
export async function nsfwjsScores(buffer) {
  const m = await model();
  const frames = pickFrames(await frameCount(buffer));
  const worst = Object.fromEntries(CLASSES.map(c => [c, 0]));
  let neutralMin = 1;
  for (const page of frames) {
    const t = await frameTensor(buffer, page);
    let preds;
    try { preds = await m.classify(t, CLASSES.length); } finally { t.dispose(); }
    for (const p of preds) {
      if (p.className === 'Neutral') neutralMin = Math.min(neutralMin, p.probability);
      else if (p.probability > worst[p.className]) worst[p.className] = p.probability;
    }
  }
  worst.Neutral = neutralMin;   // the least-neutral frame is the interesting one
  return { scores: worst, frames: frames.length, model: NSFWJS_MODEL };
}
