// filter/nsfwModel.js — v2.6.0, generalised v2.7.0
// ONNX nudity classifiers run on CPU through onnxruntime. Each takes one frame and returns P(nsfw); over an
// animated image the worst of up to 8 evenly spaced frames counts (filter/frames.js).
//
//   falconsai — Falconsai/nsfw_image_detection, ViT-base 224 px, trained on ~80k photos AND drawings (Apache-2.0).
//               Main judge since v2.6.0: nsfwjs (MobileNetV2) had blocked ordinary cartoons and memes as porn.
//   (Marqo/nsfw-image-detection-384 was evaluated 2026-12-20 as a third judge and left out: on our test set it
//   scored Van Gogh's Sunflowers 21% and a meme 36% while catching no nude painting the others missed.)
//
// The model file is fetched by the flake (pinned revision + hash); its path is in GREENBOT_NSFW_MODEL.

import * as ort from 'onnxruntime-node';
import sharp from 'sharp';
import { pickFrames, frameCount } from './frames.js';

const MODELS = {
  // ViTFeatureExtractor: resize (no crop) to 224x224, rescale /255, mean=std=0.5. Logits [normal, nsfw].
  falconsai: { env: 'GREENBOT_NSFW_MODEL', size: 224, fit: 'fill', nsfwIndex: 1 },
};

const sessions = {};
async function session(name) {
  if (!sessions[name]) {
    const p = process.env[MODELS[name].env];
    if (!p) throw new Error(`${MODELS[name].env} not set`);
    sessions[name] = ort.InferenceSession.create(p, { intraOpNumThreads: 2 });
    sessions[name].then(() => console.log(`[filter] ${name} model loaded`), () => { delete sessions[name]; });
  }
  return sessions[name];
}

async function toTensor(buffer, page, { size, fit }) {
  const { data } = await sharp(buffer, { page })
    .rotate()
    .flatten({ background: '#ffffff' })
    .resize(size, size, { fit, kernel: 'cubic' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const plane = size * size;
  const f = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    f[i]             = data[i * 3]     / 127.5 - 1;
    f[i + plane]     = data[i * 3 + 1] / 127.5 - 1;
    f[i + 2 * plane] = data[i * 3 + 2] / 127.5 - 1;
  }
  return new ort.Tensor('float32', f, [1, 3, size, size]);
}

function softmaxAt(logits, idx) {
  const a = Array.from(logits);
  const m = Math.max(...a);
  const e = a.map(x => Math.exp(x - m));
  return e[idx] / e.reduce((s, x) => s + x, 0);
}

// Worst P(nsfw) over the frames, for one model.
export async function modelScore(name, buffer, frames = null) {
  const cfg = MODELS[name];
  const s = await session(name);
  frames ??= pickFrames(await frameCount(buffer));
  let worst = 0;
  for (const page of frames) {
    const out = await s.run({ pixel_values: await toTensor(buffer, page, cfg) });
    const p = softmaxAt(out.logits.data, cfg.nsfwIndex);
    if (p > worst) worst = p;
  }
  return worst;
}

// v2.6.0 API, kept: Falconsai's score.
export const nsfwScore = (buffer) => modelScore('falconsai', buffer);
