// filter/verdict.js — v2.7.0
// The nudity decision, as one pure function so it can be unit-tested and tuned in one place.
//
// Two independent models look at every image:
//   falconsai — ViT trained on photos AND drawings (filter/nsfwModel.js). The main judge.
//   nsfwjs    — InceptionV3 (filter/nsfwjsModel.js). Good on photos, over-calls cartoons as "Hentai".
//
// Rules (thresholds in src/shared/constants.js):
//   1. falconsai ≥ FILTER_NSFW_BLOCK                                  → block   ("nsfw_model")
//   2. falconsai ≥ FILTER_AGREE_FALCONSAI AND nsfwjs explicit ≥ FILTER_AGREE_NSFWJS → block ("nsfw_agree")
//      two different models both leaning explicit is stronger evidence than either alone
//   3. nsfwjs alone, however high                                     → never blocks; logged as "disagree"
//      (that is exactly how Blocks #1–#9 happened: nsfwjs alone, on a coin flip, at a 0.40 threshold)
// "explicit" for nsfwjs = Porn + Hentai (Sexy is lingerie/swimwear: allowed).

import {
  FILTER_NSFW_BLOCK,
  FILTER_AGREE_FALCONSAI,
  FILTER_AGREE_NSFWJS,
  FILTER_DISAGREE_NSFWJS,
} from '../src/shared/constants.js';

export function nsfwjsExplicit(scores) {
  if (!scores) return 0;
  return Math.min(1, (scores.Porn ?? 0) + (scores.Hentai ?? 0));
}

const pct = (x) => `${(x * 100).toFixed(1)}%`;

// falconsai: 0..1. nsfwjs: { Porn, Hentai, ... } or null if nsfwjs failed (then rule 2 can't fire).
// Returns { block, reason, label, disagree }.
export function nudityVerdict(falconsai, nsfwjs, t = {
  block: FILTER_NSFW_BLOCK, agreeF: FILTER_AGREE_FALCONSAI, agreeN: FILTER_AGREE_NSFWJS, disagreeN: FILTER_DISAGREE_NSFWJS,
}) {
  const nx = nsfwjsExplicit(nsfwjs);
  const both = `falconsai ${pct(falconsai)}, nsfwjs explicit ${nsfwjs ? pct(nx) : 'n/a'}`;
  if (falconsai >= t.block) {
    return { block: true, reason: 'nsfw_model', label: `nudity/explicit (${both})`, disagree: false };
  }
  if (nsfwjs && falconsai >= t.agreeF && nx >= t.agreeN) {
    return { block: true, reason: 'nsfw_agree', label: `nudity/explicit — both models agree (${both})`, disagree: false };
  }
  return { block: false, reason: 'passed', label: both, disagree: !!nsfwjs && nx >= t.disagreeN };
}
