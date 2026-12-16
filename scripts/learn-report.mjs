#!/usr/bin/env node
// What has learn/ figured out? Reads $DATA_DIR/learn.json (default ./data). Read-only.
//   node scripts/learn-report.mjs            server-wide + top people
//   node scripts/learn-report.mjs <userId>   one person in detail
import fs from 'fs';
import path from 'path';

const file = path.join(process.env.DATA_DIR || path.join(process.cwd(), 'data'), 'learn.json');
if (!fs.existsSync(file)) { console.log(`nothing learned yet (${file} not written — it appears within a minute of the first message)`); process.exit(0); }
const s = JSON.parse(fs.readFileSync(file, 'utf8'));
const g = s.knobs.global;

const rate = ([h, n]) => (n ? `${Math.round((100 * h) / n)}% of ${n}` : '—');
const show = (title, stats) => {
  if (!stats) return;
  const rows = Object.entries(stats).sort((a, b) => (b[1][0] + 1) / (b[1][1] + 2) - (a[1][0] + 1) / (a[1][1] + 2));
  console.log(`  ${title.padEnd(10)} ${rows.map(([arm, st]) => `${arm} ${rate(st)}`).join(' · ')}`);
};

// Copies of learn/ (this script is piped to bot-01's node on its own, so it can't import them).
const SLUR = /n[i1]gg|wigg|fag|f4g|retard|tranny|trann|kike|chink|beaner|dyke|raghead|towelhead|^(spics?|coons?|gooks?)$/;
const STOP2 = new Set('nice cool true fine whatever arent caption edit edited copy paste format video videos photo gift wait hold anyway damn shit fuck fucking fucked bitch hell crazy funny sure omfg bruhh deadass lowkey highkey real'.split(' '));
const okWord = w => !STOP2.has(w) && !SLUR.test(w) && !/(.)\1\1/.test(w) && !/(..)\1\1/.test(w) && !/[aeiou]{4}/.test(w) && /[aeiouy]/.test(w);
const BASE = { case: { lower: 0.8, upper: 0.2 }, length: { short: 0.25, normal: 0.5, long: 0.25 }, hook: { none: 0.62, obsession: 0.25, topic: 0.13 }, bite: { normal: 0.85, ruthless: 0.15 } };
const USER_PRIOR_WEIGHT = 8, SHARPNESS = 4;
// What he actually picks now, in % (base odds leaned by what landed), next to the base odds he started from.
function odds(knob, us) {
  const base = BASE[knob], gs = g[knob] ?? {};
  const w = Object.fromEntries(Object.entries(base).map(([a, b]) => {
    const [gh, gn] = gs[a] ?? [0, 0], gm = (gh + 1) / (gn + 2);
    const [uh, un] = us?.[a] ?? [0, 0];
    return [a, b * Math.exp(SHARPNESS * ((uh + USER_PRIOR_WEIGHT * gm) / (un + USER_PRIOR_WEIGHT) - 0.5))];
  }));
  const tot = Object.values(w).reduce((x, y) => x + y, 0);
  return Object.entries(w).map(([a, x]) => `${a} ${Math.round((100 * x) / tot)}% (was ${Math.round(100 * base[a])})`).join(' · ');
}
const showOdds = (us) => { console.log('  odds now:'); for (const k of Object.keys(BASE)) console.log(`    ${k.padEnd(8)} ${odds(k, us)}`); };

function topWords(uid, n = 8) {
  const t = s.topics, u = t.users[uid];
  if (!u || !t.global.total) return [];
  return Object.entries(u.words).filter(([w, c]) => c >= 4 && okWord(w))
    .map(([w, c]) => [w, (c / u.total) / ((Math.max(0, (t.global.words[w] ?? 0) - c) + 20) / Math.max(1, t.global.total - u.total))])
    .filter(([, x]) => x > 3).sort((a, b) => b[1] - a[1]).slice(0, n).map(([w]) => w);
}

const one = process.argv[2];
if (one) {
  console.log(`person ${one}:`);
  for (const [knob, st] of Object.entries(s.knobs.users[one] ?? {})) show(knob, st);
  showOdds(s.knobs.users[one]);
  console.log(`  words seen ${s.topics.users[one]?.total ?? 0} · theirs: ${topWords(one).join(', ') || '(not enough yet)'}`);
  process.exit(0);
}

const tries = Object.values(g.case ?? {}).reduce((a, [, n]) => a + n, 0);
const hits = Object.values(g.case ?? {}).reduce((a, [h]) => a + h, 0);
console.log(`server-wide: ${tries} scored replies, ${tries ? Math.round((100 * hits) / tries) : 0}% landed`);
for (const knob of ['case', 'length', 'hook', 'bite', 'obsession']) show(knob, g[knob]);
showOdds(null);

console.log('\npeople (most scored first):');
const people = Object.entries(s.knobs.users)
  .map(([uid, k]) => [uid, Object.values(k.case ?? {}).reduce((a, [, n]) => a + n, 0), Object.values(k.case ?? {}).reduce((a, [h]) => a + h, 0)])
  .sort((a, b) => b[1] - a[1]).slice(0, 15);
for (const [uid, n, h] of people) console.log(`  ${uid}  ${n} replies, ${Math.round((100 * h) / n)}% landed · words: ${topWords(uid, 4).join(', ') || '—'}`);
