// filter/frames.js — v2.7.0. Which frames of an animated image the filter models look at.
import sharp from 'sharp';

export const FILTER_FRAMES = Number(process.env.FILTER_FRAMES ?? 8);

// Up to `max` distinct frame indexes spread evenly over `pages`, always including the first and last.
export function pickFrames(pages, max = FILTER_FRAMES) {
  const n = Math.max(1, Math.floor(pages) || 1);
  if (n <= max) return [...Array(n).keys()];
  if (max <= 1) return [0];
  const out = new Set();
  for (let i = 0; i < max; i++) out.add(Math.round((i * (n - 1)) / (max - 1)));
  return [...out];
}

export async function frameCount(buffer) {
  try { return (await sharp(buffer, { animated: true }).metadata()).pages || 1; } catch { return 1; }
}
