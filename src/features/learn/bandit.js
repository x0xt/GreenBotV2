// Pure scoring: no Discord, no files. Each knob is a set of arms with base odds (today's behaviour).
// Every arm keeps [hits, tries]. A person's score leans on the server's until they have their own record, and the pick
// is weighted, not greedy — winners come up more, everything still comes up sometimes.
import { USER_PRIOR_WEIGHT, SHARPNESS } from './config.js';

export function meanFor(arm, userStats, globalStats) {
  const [gs, gn] = globalStats?.[arm] ?? [0, 0];
  const g = (gs + 1) / (gn + 2);
  const [us, un] = userStats?.[arm] ?? [0, 0];
  return (us + USER_PRIOR_WEIGHT * g) / (un + USER_PRIOR_WEIGHT);
}

// base: { arm: weight }. Returns an arm.
export function pick(base, userStats, globalStats, rand = Math.random) {
  const arms = Object.keys(base).filter(a => base[a] > 0);
  const w = arms.map(a => base[a] * Math.exp(SHARPNESS * (meanFor(a, userStats, globalStats) - 0.5)));
  const total = w.reduce((s, x) => s + x, 0);
  let r = rand() * total;
  for (let i = 0; i < arms.length; i++) {
    r -= w[i];
    if (r <= 0) return arms[i];
  }
  return arms[arms.length - 1];
}

export function record(stats, arm, reward) {
  const cur = stats[arm] ?? [0, 0];
  stats[arm] = [cur[0] + (reward ? 1 : 0), cur[1] + 1];
}
