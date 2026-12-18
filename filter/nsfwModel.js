// filter/nsfwModel.js — v2.6.0
// The image filter's nudity judge: Falconsai/nsfw_image_detection (a ViT fine-tuned on ~80k photos AND drawings,
// Apache-2.0), run on CPU through onnxruntime. Two classes: normal / nsfw. ~0.3 s per image on bot-01.
//
// Why it replaced nsfwjs as the decider (2026-12-18): nsfwjs (MobileNetV2) blocked at 0.40 and called ordinary
// cartoons "Hentai" — 5 of the first 6 numbered blocks were memes/drawings (a purple unicorn, a Mr. Roboto GIF).
// Its bigger InceptionV3 model still put a drawing at Hentai 95%. The local Gemma vision model was tried as a
// second opinion and said "not explicit" even to L'Origine du monde, so it can't judge this either.
// This model put every false positive at <=0.2% nsfw and the one real nude drawing at 100%.
//
// The model file is fetched by the flake (pinned revision + hash) and its path given in GREENBOT_NSFW_MODEL.

import * as ort from 'onnxruntime-node';
import sharp from 'sharp';

const SIZE = 224;                      // ViTFeatureExtractor: resize (no crop) to 224x224, rescale /255, mean=std=0.5
const MODEL_PATH = process.env.GREENBOT_NSFW_MODEL || null;

let _session = null;
async function session() {
  if (!_session) {
    if (!MODEL_PATH) throw new Error('GREENBOT_NSFW_MODEL not set');
    _session = await ort.InferenceSession.create(MODEL_PATH, { intraOpNumThreads: 2 });
    console.log('[filter] nsfw model loaded');
  }
  return _session;
}

async function toTensor(buffer, page = 0) {
  const { data } = await sharp(buffer, { page })
    .rotate()
    .flatten({ background: '#ffffff' })
    .resize(SIZE, SIZE, { fit: 'fill', kernel: 'cubic' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const plane = SIZE * SIZE;
  const f = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    f[i]             = data[i * 3]     / 127.5 - 1;
    f[i + plane]     = data[i * 3 + 1] / 127.5 - 1;
    f[i + 2 * plane] = data[i * 3 + 2] / 127.5 - 1;
  }
  return new ort.Tensor('float32', f, [1, 3, SIZE, SIZE]);
}

// Returns the highest nsfw probability (0..1) over the first, middle and last frame (one frame for stills).
export async function nsfwScore(buffer) {
  const s = await session();
  let pages = 1;
  try { pages = (await sharp(buffer).metadata()).pages || 1; } catch { /* single frame */ }
  let worst = 0;
  for (const page of [...new Set([0, Math.floor(pages / 2), pages - 1])]) {
    const out = await s.run({ pixel_values: await toTensor(buffer, page) });
    const [normal, nsfw] = out.logits.data;
    const m = Math.max(normal, nsfw);
    const p = Math.exp(nsfw - m) / (Math.exp(normal - m) + Math.exp(nsfw - m));
    if (p > worst) worst = p;
  }
  return worst;
}
