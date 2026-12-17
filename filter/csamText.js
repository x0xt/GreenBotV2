// filter/csamText.js — v2.5.0
// Deterministic matcher for child-abuse-material solicitation text. Runs on message text and on text read
// out of images (OCR via the local vision model). No model judgement here: a match is a match.
//
// Why this exists: on 2026-12-17 a text-only image advertising CSAM for sale (category list + Telegram
// handles) got into the image pool and greenbot reposted it. nsfwjs only looks for nudity, so white text on
// black scored "Neutral" and passed.
//
// Two tiers:
//   HARD  — terms that only ever mean CSAM. One hit blocks.
//   MINOR + SEXUAL/SALE — a word for a minor next to a sexual or selling term blocks. Neither alone does
//   ("teen" or "telegram" by themselves are ordinary chat).

// Normalise the dodges these ads use: r#pe, p3do, c.p, s e x, unicode lookalikes, emoji padding.
export function normalise(text) {
  return String(text || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[0]/g, 'o').replace(/[1!|]/g, 'i').replace(/[3]/g, 'e').replace(/[4@]/g, 'a')
    .replace(/[5$]/g, 's').replace(/[7]/g, 't')
    .replace(/[#*]/g, 'a')                      // r#pe / r*pe → rape
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Joins single letters spaced out to dodge filters: "c p" → "cp", "p e d o" → "pedo".
function despace(n) {
  return n.replace(/\b(?:[a-z] ){1,}[a-z]\b/g, m => m.replace(/ /g, ''));
}

const HARD = [
  /\bchild ?porn/,
  /\bkiddie ?porn/,
  /\bpedo(?:phil\w*|mom|dad|s)?\b/,
  /\bpaedo\w*/,
  /\bpre ?teens?\b/,
  /\bjail ?bait\b/,
  /\bunder ?age(?:d)? (?:sex|porn|nudes?|girls?|boys?|content|vids?|videos?)\b/,
  /\bloli(?:s|con)?\b/,
  /\bshota(?:con)?\b/,
  /\bcsam\b/,
  /\bpthc\b/,
  /\ball youngs?\b/,
  /\bchild (?:sex|nudes?|rape|abuse)\b/,
];

const MINOR = /\b(?:cp|teens?|teenage\w*|youngs?|kids?|child(?:ren)?|minors?|schoolgirls?|schoolboys?|high ?sch\w*|middle ?sch\w*|little (?:girls?|boys?)|(?:1[0-7]|[1-9]) ?(?:yo|y o|years? old)|dad and (?:son|daughter)|mom and (?:son|daughter)|bro and sis)\b/;
const SEXUAL = /\b(?:porn\w*|nudes?|naked|sex\w*|rape|raped|incest|gang ?bang|leaks?|zoo|omegle|ip ?cam)\b/;
const SALE = /\b(?:telegram|zangi|session id|signal me|dm (?:me )?for|dm for your|for sale|selling|sell|price list|mega (?:link|folder)|link in bio|i got|i have all)\b/;

// Returns { hit, saleAd, term }.
//   hit    — any abuse-material signal: keep this out of the pool.
//   saleAd — the spam signature (abuse term + a contact/selling term): safe to auto-ban the poster on.
//            Bare "pedo"/"cp" in chat is NOT a saleAd — regulars throw those around as insults.
export function matchCsamText(text) {
  const none = { hit: false, saleAd: false, term: null };
  if (!text) return none;
  const n = normalise(text);
  if (!n) return none;
  const d = despace(n);
  const find = (re) => n.match(re) || d.match(re);

  const hard = HARD.map(find).find(Boolean);
  const minor = find(MINOR);
  const sexual = find(SEXUAL);
  const sale = find(SALE);

  const cp = find(/\bcp\b/);
  const abuse = hard || (minor && sexual) || (cp && sale);   // "cp" alone is copy-paste; "cp" + selling is not
  if (!abuse) return none;
  const term = hard ? hard[0] : (minor && sexual) ? `${minor[0]} + ${sexual[0]}` : 'cp';
  // a sale ad = abuse signal + a selling/contact term (or a hard term + minor term listed together, as these menus do)
  const saleAd = !!(sale || (hard && minor));
  return { hit: true, saleAd, term: sale ? `${term} + ${sale[0]}` : term };
}
