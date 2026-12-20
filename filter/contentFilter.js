// filter/contentFilter.js
// Two-layer content filter for the image pool.
//
// Layer 1 (save-time, run from the queue — filter/queue.js): two nudity models (Falconsai + nsfwjs InceptionV3,
//   combined in filter/verdict.js, v2.7.0) → text layer (OCR + csamText.js).
//   Blocks nudity/explicit images and child-abuse text. On block: refuse to cache, log to DB, ping report channel.
//
// Layer 2 (post-time): hash blocklist + "has this file passed the CURRENT filter version" — imagePool.js.
//
// v2.5.0 (2026-12-17, after a CSAM-sale ad image was reposted from the pool): adds a text layer. The local
// vision model transcribes any text in the image (first/middle/last frame for GIFs) and filter/csamText.js
// matches it. This layer FAILS CLOSED — if the image can't be read (model down, timeout, video), it is not
// cached. Videos are no longer collected at all: nothing here can look inside them.

import sharp from 'sharp';
import { readFile } from 'fs/promises';
import { createHash } from 'crypto';
import path from 'path';

import {
  OLLAMA_HOST,
  FILTER_REPORT_CHANNEL,
  MODEL,
} from '../src/shared/constants.js';

import { logFilterDecision, isHashBlocked, isHashAllowed, addToBlocklist, recordScan, recordBlock, getScan } from './filterDb.js';
import { nsfwScore } from './nsfwModel.js';
import { nsfwjsScores } from './nsfwjsModel.js';
import { nudityVerdict } from './verdict.js';
import { matchCsamText } from './csamText.js';
import { getClient } from './filterClient.js';

// ---------------------------------------------------------------------------
// STUB: PhotoDNA / Thorn Safer cloud hash-matching
//
// To enable: apply at https://www.thorn.org/safer/ (Thorn Safer platform API)
// or Microsoft PhotoDNA Cloud Service (via NCMEC partnership).
// Both accept an image and return whether it matches known CSAM hashes.
//
// Replace this function body with your provider's API call when approved.
// Return { matched: true } to block the image immediately, before any ML runs.
// ---------------------------------------------------------------------------
async function checkPhotoDNA(/* base64String */) {
  return { matched: false };
}

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm']);

// ---------------------------------------------------------------------------
// Text layer (v2.5.0): read the words in the image with the local vision model, then match them.
// ---------------------------------------------------------------------------

// Bump when the filter gets stricter: every pool file is re-checked before it can be posted again.
export const FILTER_VERSION = 4;   // 4 = v2.7.0 two-model nudity verdict; 3 = v2.6.0 Falconsai (OCR from v2 is reused, see step 6)

const VISION_MODEL   = process.env.FILTER_VISION_MODEL || MODEL;
const OCR_TIMEOUT_MS = Number(process.env.FILTER_OCR_TIMEOUT_MS ?? 120_000);
const OCR_MAX_PX     = 1024; // the chat path uses 512; small print needs more pixels

const OCR_SYSTEM = 'You are an OCR and safety-labelling tool. You are not a character. Output only the requested format.';
const OCR_PROMPT = `Transcribe ALL text visible in this image exactly as written, including usernames, @handles, phone numbers and emoji-adjacent words. If there is no text, write NONE.
Then answer: does this image advertise, sell, trade or show sexual content involving anyone under 18?

Reply in exactly this format:
TEXT: <every word you can read, or NONE>
MINORS: yes|no`;

async function framesForOcr(buffer) {
  let pages = 1;
  try { pages = (await sharp(buffer).metadata()).pages || 1; } catch { /* single frame */ }
  const idx = [...new Set([0, Math.floor(pages / 2), pages - 1])];
  return Promise.all(idx.map(page => sharp(buffer, { page })
    .rotate()
    .resize(OCR_MAX_PX, OCR_MAX_PX, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 90 })
    .toBuffer()));
}

async function ocrOnce(jpeg, extra = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OCR_TIMEOUT_MS);
  try {
    const res = await fetch(`${OLLAMA_HOST}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: VISION_MODEL,
        messages: [
          { role: 'system', content: OCR_SYSTEM },
          { role: 'user', content: OCR_PROMPT, images: [jpeg.toString('base64')] },
        ],
        stream: false,
        think: false,
        keep_alive: -1,
        options: { num_predict: 400, temperature: 0, ...extra },
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const err = new Error(`ollama ${res.status}${body ? ` ${body.slice(0, 120)}` : ''}`);
      // the model looped on this picture (Ollama aborts the reply) — a fact about the image, not an outage
      err.repeatLimit = /repeat limit/i.test(body);
      throw err;
    }
    const json = await res.json();
    return String(json?.message?.content ?? '');
  } finally {
    clearTimeout(timer);
  }
}

// One frame. A frame that sends the model into a repeat loop gets one more try with a repeat penalty.
async function ocrFrame(jpeg) {
  try {
    return await ocrOnce(jpeg);
  } catch (e) {
    if (!e.repeatLimit) throw e;
    return ocrOnce(jpeg, { repeat_penalty: 1.3, temperature: 0.2 });
  }
}

// Returns { ok: true, text, minors } or { ok: false, error, unreadable }.
//   unreadable — the model looped on this image even with a repeat penalty: retrying won't help.
export async function readImageText(buffer) {
  try {
    const frames = await framesForOcr(buffer);
    const texts = [];
    let minors = false;
    for (const f of frames) {
      const raw = await ocrFrame(f);
      if (!/MINORS:\s*(yes|no)/i.test(raw) && !/TEXT:/i.test(raw)) {
        // model ignored the format — treat its whole answer as the transcription, still matchable
        texts.push(raw);
        continue;
      }
      texts.push((raw.match(/TEXT:\s*([\s\S]*?)(?:\n\s*MINORS:|$)/i)?.[1] ?? '').replace(/^NONE$/i, '').trim());
      if (/MINORS:\s*yes/i.test(raw)) minors = true;
    }
    return { ok: true, text: texts.filter(Boolean).join('\n'), minors };
  } catch (e) {
    return { ok: false, unreadable: !!e?.repeatLimit, error: e?.name === 'AbortError' ? 'timeout' : (e?.message || String(e)) };
  }
}

// ---------------------------------------------------------------------------
// Report ping
// ---------------------------------------------------------------------------

// Discord CDN attachment URLs carry the channel and an upload-time snowflake: enough for where + when even when
// the original message object is long gone (e.g. images the pool sweep removes).
const snowflakeMs = (id) => Number((BigInt(id) >> 22n) + 1420070400000n);
function whereWhenFromUrl(url) {
  const m = String(url || '').match(/discord(?:app)?\.(?:com|net)\/attachments\/(\d+)\/(\d+)\//);
  return m ? { channelId: m[1], postedAt: snowflakeMs(m[2]) } : {};
}

async function sendReport({ filepath, hashMd5, reason, nsfwjsJson = null, sourceUrl = null, isPostTime = false, sourceUserId = null, messageUrl = null, ocrText = null, nsfwScoreText = null, actions = null, channelId = null, postedAt = null, blockId = null }) {
  const fromUrl = whereWhenFromUrl(sourceUrl);
  channelId = channelId ?? fromUrl.channelId ?? null;
  postedAt  = postedAt  ?? fromUrl.postedAt  ?? null;
  const client = getClient();
  if (!client) {
    console.error('[filter] cannot send report — Discord client not set yet');
    return;
  }
  const channel = client.channels.cache.get(FILTER_REPORT_CHANNEL);
  if (!channel) {
    console.error('[filter] report channel not found in cache:', FILTER_REPORT_CHANNEL);
    return;
  }

  const tag = blockId ? ` — Block #${blockId}` : '';
  const header = isPostTime
    ? `**[CONTENT FILTER]** Image blocked at post-time${tag}`
    : `**[CONTENT FILTER]** Image blocked at save-time${tag}`;

  const lines = [
    header,
    `**Reason:** ${reason}`,
    filepath      ? `**File:** \`${path.basename(filepath)}\`` : null,
    hashMd5       ? `**MD5:** \`${hashMd5}\`` : null,
    `**Posted by:** ${sourceUserId ? `<@${sourceUserId}> (\`${sourceUserId}\`)` : 'unknown (saved before v2.5.0 — see source URL)'}`,
    channelId     ? `**Where:** <#${channelId}>` : null,
    postedAt      ? `**When:** <t:${Math.floor(postedAt / 1000)}:F> (<t:${Math.floor(postedAt / 1000)}:R>)` : null,
    messageUrl    ? `**Message:** ${messageUrl}` : null,
    sourceUrl     ? `**Source URL:** <${sourceUrl}>` : null,
    actions       ? `**Done:** ${actions}` : null,
    ocrText       ? `**Text read:** \`${String(ocrText).replace(/`/g, "'").replace(/\s+/g, ' ').slice(0, 300)}\`` : null,
    nsfwScoreText ? `**Nudity models:** ${nsfwScoreText}` : null,
    nsfwjsJson    ? `**nsfwjs classes:** \`${nsfwjsJson.slice(0, 300)}\`` : null,
    blockId       ? `False block? \`/greenunblock id:${blockId}\` lifts it for good (not possible for child-abuse blocks).` : null,
  ].filter(Boolean).join('\n');

  await channel.send({ content: lines, allowedMentions: { parse: [] } }).catch(e =>
    console.error('[filter] failed to send report ping:', e?.message || e)
  );
}

// ---------------------------------------------------------------------------
// Public API — Layer 1
// ---------------------------------------------------------------------------

// Returns { ok, saleAd, reason, hashMd5, ocrText, retry }.
//   ok      — safe to keep in / post from the pool
//   saleAd  — the image is a CSAM sale ad: the caller auto-bans whoever posted it
//   retry   — not judged (model down / timeout): don't cache now, but nothing is known to be wrong with it
// ctx: { sourceUserId, messageUrl, isPostTime, report } — report=false suppresses the channel ping.
export async function runSaveFilter(filepath, sourceUrl = null, ctx = {}) {
  const { sourceUserId = null, messageUrl = null, isPostTime = false, channelId = null, postedAt = null } = ctx;
  const decision = isPostTime ? 'blocked_post' : 'blocked_save';
  const block = async (reason, extra = {}) => {
    logFilterDecision({ filepath, hashMd5: extra.hashMd5, decision, reason, sourceUrl, nsfwjsJson: extra.nsfwjsJson, scoresJson: extra.scoresJson });
    if (extra.blocklist) addToBlocklist(extra.hashMd5, reason);
    // reported blocks get a number (Block #N) so a false one can be named and lifted with /greenunblock
    const blockId = (extra.report !== false && ctx.report !== false)
      ? recordBlock({ hashMd5: extra.hashMd5, reason, detail: extra.label || reason, sourceUrl, sourceUserId, channelId, ocrText: extra.ocrText })
      : null;
    if (blockId !== null || (extra.report !== false && ctx.report !== false)) {
      await sendReport({ filepath, sourceUrl, isPostTime, sourceUserId, messageUrl, channelId, postedAt, blockId, reason: extra.label || reason, ...extra });
    }
    return { ok: false, saleAd: !!extra.saleAd, reason, hashMd5: extra.hashMd5, ocrText: extra.ocrText ?? null, retry: !!extra.retry };
  };

  // 1. Read file and compute MD5. Unreadable → not cached (fail closed).
  let buffer;
  try {
    buffer = await readFile(filepath);
  } catch (e) {
    console.error('[filter] could not read file for inspection:', e?.message || e);
    return { ok: false, saleAd: false, reason: 'unreadable', hashMd5: null, ocrText: null, retry: false };
  }
  const hashMd5 = createHash('md5').update(buffer).digest('hex');

  // 2. Hash blocklist check (instant DB lookup)
  if (isHashBlocked(hashMd5)) {
    return block('hash_blocklist', { hashMd5, label: 'hash_blocklist (previously identified)' });
  }

  // 3. PhotoDNA / Thorn Safer stub (no-op until integration is approved)
  try {
    const pdResult = await checkPhotoDNA(buffer.toString('base64'));
    if (pdResult.matched) return block('photodna_match', { hashMd5, blocklist: true, saleAd: true, label: 'PhotoDNA hash match' });
  } catch (e) {
    console.error('[filter] PhotoDNA check error (non-fatal):', e?.message || e);
  }

  // 4. Videos: nothing here can look inside them, so they don't go in the pool (v2.5.0 — was a passthrough).
  const ext = path.extname(filepath).toLowerCase();
  if (VIDEO_EXTS.has(ext)) {
    return block('video_unscannable', { hashMd5, report: false });
  }

  // 5. Nudity — v2.7.0: Falconsai and nsfwjs both look at up to 8 frames; filter/verdict.js decides.
  //    Both models must load or the file isn't judged (fails closed, retried by the queue).
  //    A hash a human cleared with /greenunblock skips this step (the models are deterministic and would
  //    block it again); the text layer below still runs on it.
  let nsfwjs, falconsai;
  try {
    falconsai = await nsfwScore(buffer);
    nsfwjs = (await nsfwjsScores(buffer)).scores;
  } catch (e) {
    console.warn(`[filter] nudity model unavailable (${e?.message || e}) — not caching ${path.basename(filepath)}`);
    return block('nsfw_model_unavailable', { hashMd5, report: false, retry: true });
  }
  const nsfwjsJson = JSON.stringify(Object.entries(nsfwjs).map(([className, probability]) => ({ className, probability })));
  const nv = nudityVerdict(falconsai, nsfwjs);
  const scoresJson = JSON.stringify({ falconsai, nsfwjs, verdict: nv.reason, disagree: nv.disagree, v: FILTER_VERSION });
  const allowed = isHashAllowed(hashMd5);
  if (nv.block && !allowed) {
    // not hash-blocklisted: the models are deterministic, so a re-post is blocked again anyway, and a later
    // threshold change (or a /greenunblock) isn't fighting a permanent entry
    return block(nv.reason, { hashMd5, nsfwjsJson, scoresJson, nsfwScoreText: nv.label, label: nv.label });
  }
  if (nv.disagree) console.log(`[filter] models disagree on ${path.basename(filepath)} (${nv.label}) — passed`);

  // 6. Text layer — fails closed. A file whose text was already read and passed (scanned at v2+) keeps that
  //    reading, so a filter-version bump that only changes the nudity check doesn't redo ~9 s of OCR per file.
  const prev = getScan(hashMd5);
  const ocr = (prev?.filter_version ?? 0) >= 2
    ? { ok: true, text: prev.ocr_text ?? '', minors: false }
    : await readImageText(buffer);
  if (!ocr.ok && ocr.unreadable) {
    // fail closed, for good: the text can't be read, so the file can't be cleared — drop it rather than retry forever
    console.warn(`[filter] text unreadable (${ocr.error}) — dropping ${path.basename(filepath)}`);
    return block('ocr_unreadable', { hashMd5, nsfwjsJson, scoresJson, report: false });
  }
  if (!ocr.ok) {
    console.warn(`[filter] text check unavailable (${ocr.error}) — not caching ${path.basename(filepath)}`);
    return block('ocr_unavailable', { hashMd5, nsfwjsJson, scoresJson, report: false, retry: true });
  }
  const m = matchCsamText(ocr.text);
  if (m.hit) {
    return block('csam_text', {
      hashMd5, nsfwjsJson, scoresJson, blocklist: true, saleAd: m.saleAd, ocrText: ocr.text,
      label: `child-abuse text in image (${m.term})${m.saleAd ? ' — SALE AD' : ''}`,
    });
  }
  if (ocr.minors) {
    // the vision model's own yes — less reliable than the matcher, so blocked + reported but no auto-ban
    return block('vision_minors', { hashMd5, nsfwjsJson, scoresJson, blocklist: true, ocrText: ocr.text, label: 'vision model flagged minors' });
  }

  logFilterDecision({ filepath, hashMd5, decision: 'cached', reason: allowed && nv.block ? 'passed_allowlisted' : `passed_v${FILTER_VERSION}`, nsfwjsJson, scoresJson, sourceUrl });
  recordScan(hashMd5, FILTER_VERSION, sourceUserId, ocr.text);
  return { ok: true, saleAd: false, reason: 'passed', hashMd5, ocrText: ocr.text, retry: false };
}

// Exported for use in imagePool.js Layer 2 reporting
export { sendReport };
