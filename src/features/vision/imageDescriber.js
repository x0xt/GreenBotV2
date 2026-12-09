import sharp from 'sharp';

const MAX_BYTES = 10 * 1024 * 1024;
const SUPPORTED = /\.(jpe?g|png|gif|webp)$/i;

async function fetchBuffer(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch failed ${res.status}`);
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_BYTES) throw new Error('attachment too large');
  return Buffer.from(buf);
}

// Fit inside 512 px, JPEG. Ollama does not downscale for gemma4: a 2200 px photo was ~1,090 image tokens and 37 s
// on bot-01; at 512 px it is ~120 tokens and ~3.7 s, and the model still reads label text. Below 512 the token
// count stops dropping (measured 2026-12-09). For GIFs this takes the first frame.
export const VISION_MAX_PX = 512;
async function shrinkForVision(buffer) {
  return sharp(buffer, { pages: 1 })
    .rotate()
    .resize(VISION_MAX_PX, VISION_MAX_PX, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 85 })
    .toBuffer();
}

// Returns { base64, isGif } or null
export async function prepareAttachment(attachment) {
  if (!attachment?.url) return null;
  if (!SUPPORTED.test(attachment.name ?? '')) return null;

  try {
    const buffer = await fetchBuffer(attachment.url);
    const isGif = /\.gif$/i.test(attachment.name ?? '') || attachment.contentType?.includes('gif');

    const finalBuffer = await shrinkForVision(buffer);
    return { base64: finalBuffer.toString('base64'), isGif };
  } catch {
    return null;
  }
}
