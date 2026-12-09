# Changelog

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

