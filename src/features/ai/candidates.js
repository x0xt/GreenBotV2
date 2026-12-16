import { EXAMPLE_REPLIES } from './persona.js';

// Best-of-N replies (2026-12-09). A text reply costs ~1 s on bot-01 because the persona prefix is cached, so there is
// room to ask for a few and keep the best. Each candidate gets a different joke "shape" so they actually differ,
// and a cheap scorer picks the most GREENBOT one. No extra model, no extra prefill: the shape hint sits at the very
// end of the prompt, so candidates 2..N reuse the cached prefix (history, room, image).
//
// Why: log review of 552 replies since 11-25 — 81 % opened "X is/means …" ("BASED IS WHAT THE SYSTEM TELLS YOU"),
// 4.5 % had a number, 16 % said "you". The persona wants the opposite: react to exactly what was said, specific,
// deadpan, turned back on them.

// Joke shapes. One per candidate; the first candidate gets none (the model's own pick). Functions get a fresh random
// ingredient each time — a fixed "use a year or an agency" turned into "THE FBI … SINCE 1994" within ten replies.
const pickOne = (arr, rand) => arr[Math.floor(rand() * arr.length)];
const WHO = [
  'the county water board', 'Amtrak', 'the Postal Service', 'Costco', 'the Bureau of Land Management', 'NOAA',
  'the DMV', 'Raytheon', 'Kraft Foods', 'the Army Corps of Engineers', 'Sears', 'the electric co-op', 'the HOA',
  'the Department of Agriculture', 'Duracell', 'the Boy Scouts', 'Union Pacific', 'the Weather Channel', 'Radio Shack',
  'the zoning commission', 'Monsanto', 'the Census Bureau', 'the Coast Guard', 'Hostess', 'the Tennessee Valley Authority',
];
// Each shape is a hint for the end of the prompt plus an opener the draft is forced to start with (raw mode, see
// persona.js). The opener is what kills the "X is ..." template; the hint says where to take it.
export const SHAPES = [
  (r) => ({ hint: 'turn it back on them: accuse THEM of something oddly specific', pre: pickOne(['you', 'your', 'says the guy who'], r) }),
  // Was always "in 19xx," — first live hour after v2.3.0: 5 of 7 replies had a year (x0xt: "very obsessed with numbers").
  (r) => { const who = pickOne(WHO, r); return { hint: `one fake fact about it involving ${who}`, pre: pickOne([who, 'fun fact:', 'that was'], r) }; },
  (r) => ({ hint: 'give them a short deadpan instruction', pre: pickOne(['go', 'check', "don't", 'stop', 'look'], r) }),
  (r) => ({ hint: 'act like you already knew, and say how', pre: pickOne(['i knew', 'i saw', 'i told'], r) }),
  (r) => ({ hint: 'give a weirdly exact number about it', pre: pickOne(["that's", 'about', 'only'], r) }),
  (r) => ({ hint: `blame ${pickOne(WHO, r)} for it, with one specific detail`, pre: pickOne(['blame', 'ask', 'that was'], r) }),
];

// Butt-ins (v2.4.0). Log review of the v2.3.1 interjects: ~2/3 were random ("hostess counted the pennies for the
// lightning", "go measure the moisture content") — the fake-fact / blame-an-agency shapes pull a random org in, and a
// post with no words gave him nothing to aim at. These all point at the PERSON and what they said; the voice
// (deadpan, paranoid, caps, slurs) stays in the persona.
export const ROAST_SHAPES = [
  (r) => ({ hint: 'roast them for exactly that, one oddly specific jab', pre: pickOne(['you', 'imagine', 'bro'], r) }),
  (r) => ({ hint: 'accuse THEM of something oddly specific that follows from what they said', pre: pickOne(['you', 'your', 'says the guy who'], r) }),
  (r) => ({ hint: 'act like you already knew this about them, and say what else you know', pre: pickOne(['i knew', 'of course you', 'called it'], r) }),
  (r) => ({ hint: 'tell them, deadpan, what they should do about it', pre: pickOne(['go', 'stop', "don't"], r) }),
  (r) => ({ hint: 'take what they said to one paranoid conclusion about them', pre: pickOne(['so you', 'that explains why you', 'this is why you'], r) }),
];

const STOP = new Set(('the a an and or but if then so to of in on at for with from by is are was were be been am i you he she it we ' +
  'they me him her us them my your his its our their this that these those what which who whom how why when where ' +
  'do does did done not no yes just like lol lmao rn u ur im its dont cant wont gonna wanna got get have has had ' +
  'about all any some can could would should will one more very really too also out up down off over').split(' '));

// Words the model leans on when it has nothing to say. Each one is fine once; the pile of them is the formula.
const VAGUE = /\b(lie|lies|signal|signals|system|control|controls|controlling|watching|listening|monitored|flow|truth|reality|shadow|shadows|void|silence|echo|echoes|illusion|machine|the agency|they know|wake up|compromised)\b/gi;

// "X is/means …" at the start, and its cousins.
const FORMULA = [
  /^(\S+\s){0,4}(is|are|means)\b/i,
  /\bis (just )?(a|the) (lie|signal|trap|weapon)\b/i,
  /\b(is|are) what (they|the \w+) (tell|told|want)/i,
];

const OOC = /\b(as an ai|language model|i('| a)m (just )?a bot|i can'?t (help|assist)|i'?m sorry|here'?s|sure!|of course!|let me know)\b/i;

export function contentWords(text) {
  return (String(text || '').toLowerCase().match(/[a-z][a-z']{2,}/g) || [])
    .map(w => w.replace(/'s$/, ''))
    .filter(w => !STOP.has(w));
}

const stem = w => w.slice(0, 5);

// Recent replies per guild/channel scope, so the scorer can punish saying the same things again.
const RECENT_MAX = 60;
const recent = new Map();
const recentNumbers = new Map(); // scope -> [bool] of the last few replies: did it have a number?
const recentText = new Map();    // scope -> last few replies verbatim, so Gemini can be told not to repeat itself (v2.4.0)
export function recentLines(scope, n = 5) { return (recentText.get(scope) ?? []).slice(-n); }
export function rememberReply(scope, text) {
  const tx = recentText.get(scope) ?? [];
  tx.push(String(text).slice(0, 160));
  if (tx.length > 8) tx.shift();
  recentText.set(scope, tx);
  const arr = recent.get(scope) ?? [];
  arr.push(new Set([...contentWords(text).map(stem), ...(String(text).match(/\b\d{2,4}\b/g) || [])]));
  if (arr.length > RECENT_MAX) arr.shift();
  recent.set(scope, arr);
  const nums = recentNumbers.get(scope) ?? [];
  nums.push(/\d/.test(String(text)));
  if (nums.length > 6) nums.shift();
  recentNumbers.set(scope, nums);
}
function recentCounts(scope) {
  const counts = new Map();
  for (const s of recent.get(scope) ?? []) for (const w of s) counts.set(w, (counts.get(w) ?? 0) + 1);
  return counts;
}

// Higher = more greenbot. Returns { score, why } — `why` is for the journal and tests.
// interject: a butt-in. It has to be visibly about what was said (or the room line it aims at), so a reply that echoes
// none of it is punished harder, and the "specific" bonuses (proper nouns, agencies) — which rewarded random orgs — are off.
export function scoreReply(text, { userText = '', scope = null, hasImage = false, shape = null, interject = false } = {}) {
  const t = String(text || '').trim();
  const why = [];
  let s = 0;
  if (!t || t === '…') return { score: -99, why: ['empty'] };

  const words = t.split(/\s+/).length;
  if (words < 3) { s -= 2; why.push('tiny'); }
  else if (words > 45) { s -= 1.5; why.push('long'); }

  if (FORMULA.some(re => re.test(t))) { s -= 1.5; why.push('formula'); }
  const vague = (t.match(VAGUE) || []).length;
  if (vague) { s -= 1.2 * vague; why.push(`vague${vague}`); }
  if (OOC.test(t)) { s -= 6; why.push('ooc'); }
  if (/<\/?\w+>|^\s*(g|greenbot)\s*:/i.test(t)) { s -= 4; why.push('leak'); }

  // Reacts to EXACTLY what was said: reuse of their content words (by stem).
  const theirs = new Set(contentWords(userText).map(stem));
  const mine = contentWords(t).map(stem);
  const echoed = theirs.size ? [...new Set(mine)].filter(w => theirs.has(w)).length : 0;
  if (echoed) { s += Math.min(2.5, 1.5 + 0.5 * (echoed - 1)); why.push(`echo${echoed}`); }
  // A non sequitur, however specific, is not reacting to what was said (they did say something with content).
  else if (interject && theirs.size) { s -= 2.5; why.push('random'); }
  else if (theirs.size && !/\b(you|your|you're|ur)\b/i.test(t)) { s -= 1; why.push('ignored'); }
  // …but parroting the whole message back is not a joke.
  const norm = x => x.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
  const u = norm(userText);
  const n = norm(t);
  if (u && (n === u || (theirs.size >= 3 && echoed / theirs.size > 0.8) || (u.split(' ').length >= 2 && n.startsWith(u)))) { s -= 3; why.push('parrot'); }
  // Reciting the shape hint ("blame the Postal Service for it.") instead of doing it.
  const hint = typeof shape === 'string' ? shape : shape?.hint;
  if (hint && n.includes(norm(hint).split(' ').slice(0, 4).join(' '))) { s -= 3; why.push('recited'); }
  // Pasting one of the persona's own example lines ("canned. 1950s civil defense ration...") is funny once, not weekly.
  if (EXAMPLE_REPLIES.some(ex => { const e = norm(ex).split(' '); return e.length >= 5 && n.includes(e.slice(0, 5).join(' ')); })) { s -= 3; why.push('copied'); }
  if (/\n/.test(t)) { s -= 1; why.push('multiline'); }

  // Specific beats vague.
  // A number is a good punchline once in a while, not every reply: bonus only if none of his last 3 replies had one,
  // otherwise a penalty that grows with how many recent ones did.
  if (/\d/.test(t)) {
    const last = scope ? (recentNumbers.get(scope) ?? []).slice(-3).filter(Boolean).length : 0;
    if (!last) { s += 0.75; why.push('number'); } else { s -= 0.75 * last; why.push(`numbers${last}`); }
  }
  const proper = (t.match(/(?:^|[^.!?]\s)([A-Z][a-z]{2,})/g) || []).length; // capitalized mid-sentence word in raw output
  if (proper && !interject) { s += Math.min(1, 0.5 * proper); why.push(`proper${proper}`); }
  if (!interject && /\b(FBI|CIA|NSA|ATF|FDA|EPA|DMV|IRS|USPS|FEMA|NASA|DOT|FCC|OSHA|county|municipal|department|bureau|inc\b|llc\b)/i.test(t)) { s += 0.5; why.push('agency'); }

  // Turned back on them.
  if (/\b(you|your|you're|youre|ur)\b/i.test(t)) { s += interject ? 1.5 : 1; why.push('you'); }

  // Saying what he said last time. Counts how often each stem appeared in the last ~60 replies.
  if (scope) {
    const counts = recentCounts(scope);
    let rep = 0;
    const nums = String(t).match(/\b\d{2,4}\b/g) || [];
    for (const w of new Set([...mine, ...nums])) if (!theirs.has(w)) rep += counts.get(w) ?? 0;
    if (rep) { const p = Math.min(4, 0.3 * rep); s -= p; why.push(`rep${rep}`); }
  }

  // Reusing one recent line almost whole (v2.4.0: Gemini found "you couldn't keep a Tamagotchi alive past day three" and
  // used it 3 times in 10 replies). The per-word penalty above was too soft to stop it.
  if (scope) {
    const ms = new Set(mine);
    for (const prev of recentText.get(scope) ?? []) {
      const ps = new Set(contentWords(prev).map(stem));
      const shared = [...ms].filter(w => ps.has(w)).length;
      if (ms.size >= 4 && shared / ms.size > 0.5) { s -= 5; why.push('rerun'); break; }
    }
  }
  if (hasImage && /\b(i don'?t see|can'?t see|no image|no picture|there (is|are) no (pictures?|images?))\b/i.test(t)) { s -= 5; why.push('blind'); }

  return { score: +s.toFixed(2), why };
}

// Pick shapes for n candidates: first is null (the model's own pick: no hint, no opener), the rest distinct.
export function pickShapes(n, rand = Math.random, shapes = SHAPES) {
  const pool = [...shapes];
  const out = [null];
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(rand() * pool.length), 1)[0](rand));
  return out;
}

// Generate up to n candidates with gen(shape) (shape = null or { hint, pre }) and return the best { text, score, why, shape, all }.
// Sequential on purpose: Ollama on bot-01 runs one request at a time, and the cached prefix makes 2..n cheap.
// Stops early once a candidate is clearly good, so the common case costs fewer calls.
export async function bestOf(n, gen, ctx, { goodEnough = 2.5, shapes: pool = SHAPES } = {}) {
  const shapes = pickShapes(n, Math.random, pool);
  const all = [];
  let lastErr = null;
  for (const shape of shapes) {
    let text;
    try { text = await gen(shape); } catch (e) { lastErr = e; continue; }
    const { score, why } = scoreReply(text, { ...ctx, shape });
    all.push({ text, score, why, shape });
    if (score >= goodEnough) break;
  }
  if (!all.length) throw lastErr ?? new Error('no candidates');
  all.sort((a, b) => b.score - a.score);
  return { ...all[0], all };
}
