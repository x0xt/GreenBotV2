# Changelog

## v2.4.0 — 2026-12-15

**Gemini brain, roasts that land, conversations.**

Added
- **Gemini backend** (`GREENBOT_LLM=gemini`, `src/features/ai/geminiClient.js`): Gemini 3.5 Flash-Lite by default, native
  API with safetySettings OFF, thinking `low`. Any failure (error, timeout, empty/blocked) falls back to the local model
  for that draft. Own persona (`personaGemini.js`): x0xt's XML prompt, tuned on 24 real prompts — slang 19→3/22, fake
  year 17→~2/22, "county water board" 18→1/22, 24→15 words. ~0.6 s per call vs ~6 s local.
- **Roast butt-ins** (`interject.js`): about 2/3 of v2.3.1 butt-ins had nothing to do with the post. Each one now picks a
  target first — the post, else what that person said earlier, else the latest meaty line in the room (and replies to
  that message) — and roast-shaped drafts aim at the person. Nothing to aim at (bare emoji, "a link" with no preview) →
  he stays quiet. Scorer: butt-ins that echo none of the target lose 2.5; agency/proper-noun bonuses off for them.
- **Ruthless** turns (learn knob `bite`, 15 % to start; 12 % fixed with learn off): drops the act and roasts the person;
  on Gemini also sees their profile picture (custom avatars only). No slurs, nothing about protected traits.
- **Conversations:** history 4 → 8 exchanges per channel, each line tagged with the speaker; butt-ins remembered; if he
  answered you in the last 5 min there's no random ghost / "k." and he's told to keep the bit going.
- **Background:** last 10 human messages (15 min) for replies and butt-ins, labelled as chatter not said to him.
- learn report shows the odds he actually picks now next to the starting odds.

Fixed
- learn topic words: slurs, filler ("nice", "caption") and keyboard mash were becoming topics, so the hint told the
  model "they always talk about <slur>". Filtered when counting and when reading (no migration); a word counts once per
  message.
- learn scoring: a reply that only tells him off ("stfu", "nobody asked") is a miss, not a hit.
- Scorer: a draft that mostly repeats one recent line loses 5 (Gemini reused one roast 3× in 10).

Removed
- learn knob **heat** (temperature): 195 scored replies, arms within 3 points — noise.

## v2.3.1 — 2026-12-09

Fixed
- **Too many numbers.** First hour of v2.3.0: 5 of 7 replies had a year. The fake-fact draft always opened "in 19xx,",
  the "say exactly how you knew" hint invited dates, and the scorer rewarded any number. Now a number earns a bonus
  only if none of his last 3 replies had one (penalty otherwise), the fake-fact draft opens with the company or
  "fun fact:", and the garble-prone "exactly" opener is gone. Live-model check: 3 of 13 replies with a number, spaced.

## v2.3.0 — 2026-12-09

**Less formula, more GREENBOT.** A log review of 552 replies found 81 % opened with the same template ("X is/means a
lie / a signal / what they want you to think"), 4.5 % had a single number, and the persona's "specific beats vague"
was mostly ignored.

Added
- **Best of 3** (`src/features/ai/candidates.js`): up to 3 drafts per reply. Drafts 2–3 each get a joke shape: a
  hint plus a **prefilled opener** ("you", "in 1967,", "go"…) via Ollama raw mode, so they can't open with the
  template. A scorer keeps the draft that reacts to what was said, is specific, and isn't something he said recently.
- **Persona in code** (`src/features/ai/persona.js`): Modelfile7's text, two template-teaching examples replaced, four
  examples of other joke shapes added. The Modelfile persona is still what `GREENBOT_BEST_OF=1` uses.
- `PICK:` journal line per reply: chosen score, why, the other drafts' scores, which shape/opener won.

Measured on 43 real prompts with his model (v2.2.0 single reply → v2.3.0):

| | v2.2.0 | v2.3.0 |
|---|---|---|
| opens with "X is/means…" | 84 % | 19 % |
| has a number | 2 % | 44 % |
| vague filler (lie/signal/control…) | 47 % | 7 % |
| talks to "you" | 35 % | 58 % |
| time per text reply on bot-01 | ~1 s | ~3–4 s |

Tried and dropped: temperature 0.9 plus a style line (worse, parrots); drafts in parallel with `OLLAMA_NUM_PARALLEL=3`
(3.0 s → 2.1 s, but a second ~3.5 GB model copy on a 10 GB VM); "don't open with X is" alone (84 % → 77 %).

Fixed
- **Butt-ins on images were blind.** The image was downloaded and shrunk but never sent to the model on the
  interjection path, and most interjections fire on media. He now sees it (and the message it replies to).
- Replies to his pool images that are commands for another bot (`n.` / `p.` prefixes) no longer get a reply.
- A leaked few-shot `G:` label at the start of a reply is stripped.

## v2.2.0 — 2026-12-09

**He reads the room, sees properly, and learns what lands.**

Added
- **Room context:** each reply sees the last 12 human messages in the channel from the past 15 minutes (6 for butt-ins).
- **Reply context:** replying to someone's message makes him see that message: who said it, its text, and its image.
- **Learning (`src/features/learn/`):** every reply is scored (reaction / reply / the person laughing). Per person,
  he leans case, length, temperature and hook toward what lands. Pet-topic hooks come from words a person uses far
  more than everyone else (word counts only). Self-contained, with off switches (`learn.off` file,
  `LEARN_ENABLED=0`, error breaker). `scripts/learn-report.mjs` shows what it learned.
- **Obsession rotation:** about a quarter of replies get one concrete obsession out of 26, never the same twice in a row
  per channel. This replaces looping on the water table and trains.
- One `LLM:` journal line per reply: context used, hook, image, tokens, time.

Changed
- **Vision is fast:** images are shrunk to fit 512 px before the model sees them. A 2200 px photo went from ~37 s to
  ~4 s on CPU, and label text is still readable.
- ALL CAPS on 20 % of replies (was 50 %).
- Production build is Nix (`flake.nix`: deps and code split, so a code change ships ~1 MB). The Dockerfile is legacy.
- README and privacy policy rewritten to match what the bot actually does and stores.

Fixed
- Skipped (non-image or oversize) links threw `IMAGE ERR … destroy is not a function` about 100×/day (v2.1.4).

Removed
- Member data (`data/suggestions.json`, `data/milestones.db`) is no longer in the repository; runtime data lives only
  in the bot's state directory.

## v2.1.x and earlier

v1.8 – v2.1 are described in the GitHub release notes for each tag. Older entries follow.

## v1.7.3
- Fix: throttle image generation spam
- Fix: /todo + suggestions stability
- Add: #completed channel support
- Add: /lobotomy command (restricted to OWNER/ADMIN via .env)

