// Unit tests for the nudity decision (filter/verdict.js). No models needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nudityVerdict, nsfwjsExplicit } from '../filter/verdict.js';

const T = { block: 0.85, agreeF: 0.5, agreeN: 0.8, disagreeN: 0.9 };
const nj = (Porn = 0, Hentai = 0, Sexy = 0) => ({ Porn, Hentai, Sexy, Neutral: 1 - Porn - Hentai - Sexy, Drawing: 0 });

test('Falconsai alone over its threshold blocks', () => {
  const v = nudityVerdict(0.9, nj(0, 0), T);
  assert.equal(v.block, true);
  assert.equal(v.reason, 'nsfw_model');
});

test('Falconsai blocks even when nsfwjs failed', () => {
  assert.equal(nudityVerdict(0.95, null, T).block, true);
});

test('nsfwjs alone never blocks, however sure (Blocks #1-#9 were this)', () => {
  for (const s of [nj(0.52), nj(0.64), nj(0.999), nj(0, 0.99), nj(0.5, 0.5)]) {
    const v = nudityVerdict(0.06, s, T);
    assert.equal(v.block, false, JSON.stringify(s));
  }
});

test('both models leaning explicit blocks', () => {
  const v = nudityVerdict(0.69, nj(0.989), T);   // Titian, Venus of Urbino
  assert.equal(v.block, true);
  assert.equal(v.reason, 'nsfw_agree');
});

test('agreement needs both thresholds', () => {
  assert.equal(nudityVerdict(0.49, nj(0.99), T).block, false);
  assert.equal(nudityVerdict(0.80, nj(0.79), T).block, false);
  assert.equal(nudityVerdict(0.50, nj(0.80), T).block, true);
});

test('Sexy (swimwear/lingerie) does not count as explicit', () => {
  assert.equal(nsfwjsExplicit(nj(0, 0, 0.99)), 0);
  assert.equal(nudityVerdict(0.8, nj(0, 0, 0.99), T).block, false);
});

test('Porn + Hentai add up, capped at 1', () => {
  assert.equal(nsfwjsExplicit(nj(0.45, 0.4)).toFixed(2), '0.85');
  assert.equal(nsfwjsExplicit({ Porn: 0.9, Hentai: 0.9 }), 1);
});

test('disagreement is flagged, not blocked', () => {
  const v = nudityVerdict(0.06, nj(0.95), T);
  assert.equal(v.block, false);
  assert.equal(v.disagree, true);
  assert.equal(nudityVerdict(0.06, nj(0.5), T).disagree, false);
});
