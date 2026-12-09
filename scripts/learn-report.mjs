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

function topWords(uid, n = 8) {
  const t = s.topics, u = t.users[uid];
  if (!u || !t.global.total) return [];
  return Object.entries(u.words).filter(([, c]) => c >= 4)
    .map(([w, c]) => [w, (c / u.total) / ((Math.max(0, (t.global.words[w] ?? 0) - c) + 20) / Math.max(1, t.global.total - u.total))])
    .filter(([, x]) => x > 3).sort((a, b) => b[1] - a[1]).slice(0, n).map(([w]) => w);
}

const one = process.argv[2];
if (one) {
  console.log(`person ${one}:`);
  for (const [knob, st] of Object.entries(s.knobs.users[one] ?? {})) show(knob, st);
  console.log(`  words seen ${s.topics.users[one]?.total ?? 0} · theirs: ${topWords(one).join(', ') || '(not enough yet)'}`);
  process.exit(0);
}

const tries = Object.values(g.case ?? {}).reduce((a, [, n]) => a + n, 0);
const hits = Object.values(g.case ?? {}).reduce((a, [h]) => a + h, 0);
console.log(`server-wide: ${tries} scored replies, ${tries ? Math.round((100 * hits) / tries) : 0}% landed`);
for (const knob of ['case', 'length', 'heat', 'hook', 'obsession']) show(knob, g[knob]);

console.log('\npeople (most scored first):');
const people = Object.entries(s.knobs.users)
  .map(([uid, k]) => [uid, Object.values(k.case ?? {}).reduce((a, [, n]) => a + n, 0), Object.values(k.case ?? {}).reduce((a, [h]) => a + h, 0)])
  .sort((a, b) => b[1] - a[1]).slice(0, 15);
for (const [uid, n, h] of people) console.log(`  ${uid}  ${n} replies, ${Math.round((100 * h) / n)}% landed · words: ${topWords(uid, 4).join(', ') || '—'}`);
