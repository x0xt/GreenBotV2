// "What is this person about": word counts only, never sentences. A word is theirs when they use it far more than
// the server does (their rate ÷ server rate). Vocab is capped per person, so it tracks what they talk about lately.
import { getState, markDirty } from './store.js';
import { TOPIC_MIN_USER_WORDS, TOPIC_MIN_COUNT, TOPIC_USER_VOCAB, TOPIC_GLOBAL_VOCAB } from './config.js';

const STOP = new Set(`
about above after again against all also always another anyone anything around because been before being below between
both cant could couldnt didnt does doesnt doing done dont down during each else even ever every from further gonna gotta
have havent having here hers herself himself into isnt itself just know like lmao lmfao maybe more most much must myself
need never nothing only other ours ourselves over own really same shall should shouldnt since some something still such
sure than that thats their theirs them themselves then there these they thing things think this those though through
time today told took under until very want wanna wasnt were werent what whats when where which while whom whose will
with wont would wouldnt yall yeah your yours yourself yourselves youre okay alright actually literally probably pretty
right going getting make made said says thank thanks please good well back still kinda sorta stuff yeah yesss nope
greenbot green bot image link post message lol haha hahaha bruh dude guys people someone everyone tonight tomorrow
yesterday first last next feel look looks looking come came take give gave tell call called work works working
`.split(/\s+/).filter(Boolean));

function words(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<a?:\w+:\d+>|<[@#][!&]?\d+>/g, ' ')
    .replace(/[’']/g, '')
    .match(/[a-z]{4,15}/g)?.filter(w => !STOP.has(w)) ?? [];
}

function prune(map, keep) {
  const entries = Object.entries(map);
  if (entries.length <= keep * 1.25) return map;
  return Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, keep));
}

export function observeText(userId, text) {
  const ws = words(text);
  if (!ws.length) return;
  const t = getState().topics;
  const u = (t.users[userId] ??= { total: 0, words: {} });
  for (const w of ws) {
    u.words[w] = (u.words[w] ?? 0) + 1;
    t.global.words[w] = (t.global.words[w] ?? 0) + 1;
  }
  u.total += ws.length;
  t.global.total += ws.length;
  u.words = prune(u.words, TOPIC_USER_VOCAB);
  t.global.words = prune(t.global.words, TOPIC_GLOBAL_VOCAB);
  markDirty();
}

export function topWords(userId, n = 5) {
  const t = getState().topics;
  const u = t.users[userId];
  if (!u || u.total < TOPIC_MIN_USER_WORDS || t.global.total - u.total <= 0) return [];
  return Object.entries(u.words)
    .filter(([, c]) => c >= TOPIC_MIN_COUNT)
    // compare against everyone else (server minus this person), or a heavy talker's own words never look distinctive
    .map(([w, c]) => [w, (c / u.total) / ((Math.max(0, (t.global.words[w] ?? 0) - c) + 20) / Math.max(1, t.global.total - u.total))])
    .filter(([, score]) => score > 3)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([w]) => w);
}

export function topicFor(userId, rand = Math.random) {
  const top = topWords(userId);
  return top.length ? top[Math.floor(rand() * top.length)] : null;
}
