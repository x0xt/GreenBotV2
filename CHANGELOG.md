# Changelog

## v2.3.0 — 2026-12-09

**Less formula, more GREENBOT.** A log review of 552 replies found 81 % opened with the same template ("X is/means a
lie / a signal / what they want you to think"), 4.5 % had a single number, and the persona's "specific beats vague"
was mostly ignored.

Added
- **Best of 3** (`src/features/ai/candidates.js`): up to 3 drafts per reply, each nudged toward a different joke shape,
  and a scorer keeps the one that reacts to what was said, is specific, and isn't something he said recently. On 48
  real prompts vs v2.2.0: template opener 83 % → 40 %, has a number 8 % → 31 %, vague filler 27 % → 8 %. Costs
  ~3–4 s per reply instead of ~1 s on CPU. `GREENBOT_BEST_OF=1` turns it off.
- `PICK:` journal line per reply: chosen score, why, the other drafts' scores, which shape won.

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

