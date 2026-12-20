# Changelog

## v2.7.0 — 2026-12-20

**The image filter runs from a queue, uses both nudity models properly, and is tested on every change.**
Why: Blocks #1, #2 and #9 (2026-12-18) were memes — a Mr. Roboto GIF, a dancing monkey, a man with a giant spoon —
blocked by nsfwjs alone on coin flips (Porn 0.52/0.54/0.64 vs Neutral 0.47/0.44/0.34) at a 0.40 threshold, after it had
seen only a 224 px centre crop of the first frame. And a lifted block couldn't stay lifted: the model blocked it again.

- **Queue** (`filter/queue.js`): images download into `medias/incoming/` and are checked one at a time, oldest first;
  only passes are moved into the pool. Survives restarts (rows + files reconciled on start). Can't-judge-yet (model
  down) → retried with backoff (1 min … 6 h), dropped after 8 tries (fail closed). 3 failures in a row pause it 5 min.
  Hard cap 2000. Hourly `[filter-queue] depth=…` journal line; a ping in the report channel at 300 deep or 12 h behind,
  and when it clears. The pool sweep shares the queue's lane and yields to it. A CSAM sale ad found by the queue
  re-fetches the message to ban the poster and delete it.
- **nsfwjs done properly** (`filter/nsfwjsModel.js`): InceptionV3 (299 px) instead of MobileNetV2, the whole picture
  instead of a centre crop, up to 8 frames of a GIF instead of 1, transparency on white. nsfwjs 4.3.0 → 4.4.0.
- **Two-model verdict** (`filter/verdict.js`): Falconsai ≥ 85 % blocks alone (as before); Falconsai ≥ 50 % AND nsfwjs
  Porn+Hentai ≥ 80 % blocks as `nsfw_agree`; nsfwjs alone never blocks (≥ 90 % while Falconsai disagrees is logged).
  Measured: InceptionV3 alone still calls the spoon GIF 82 % porn, so it can't be trusted alone. Falconsai now also
  looks at 8 frames (was 3). Both scores go to `filter_log.scores_json` and the report.
- **`/greenunblock` sticks:** the hash is allowlisted, so the nudity models skip it (text layer still runs). Child-abuse
  blocks (`csam_text`, `vision_minors`, `photodna_match`) can't be lifted from Discord.
- `FILTER_VERSION` 4: the pool is re-checked (stored OCR reused).
- **Tests** (`tests/`, `npm test`, `nix flake check`): verdict rules, frame picking, queue (pass/block/retry/drop,
  restart recovery, cap, lane), lift/allowlist, CSAM matcher negatives, and a **regression set**
  (`tests/fixtures/manifest.json`) run with the real models: the three false-positive GIFs, Mona Lisa and Sunflowers
  must pass; two public-domain nude paintings must be blocked (one by each rule).
- **Keeping it current:** Dependabot (weekly, Saturday) — minor/patch npm updates as one PR that **auto-merges when
  CI passes**; majors wait for a human. CI = `nix flake check` on every PR/push. `model-watch` opens a PR when Hugging
  Face has a new Falconsai file. Flake: `importNpmLock` replaces `npmDepsHash`, so a lockfile change needs no
  hand-edited hash; its hook is built with Node 22 (the stock one compiled better-sqlite3 against Node 24 — the
  tests caught it).
- `scripts/filter-eval.mjs`: score images with both models (and `--old` nsfwjs) without touching the database.
- Evaluated and left out: Marqo/nsfw-image-detection-384 as a third judge (Sunflowers 21 %, a meme 36 %, caught no
  painting the others missed). Classical nudes mostly pass (Falconsai: Olympia 0 %, Maja 0.2 %) — art, not the target.
- Shadow run over the live pool (342 images): the new verdict adds no block the current one wouldn't make; median
  check 0.3 s, worst 10 s before OCR. Intake is ~30–470 images/day, so the queue stays near empty.
- Removed: unused moondream2 gore check, MobileNetV2 crop path.

## v2.6.1 — 2026-12-18

- **Pool sweep no longer stalls on one file.** Since v2.5.1 the sweep had been stuck 134 times on one 262-frame GIF:
  the vision model looped on its middle frame, Ollama aborted with `token repeat limit reached` (HTTP 500), and any
  OCR error read as "model down", so the sweep paused there every 10 minutes and ~400 of 500 pool files were never
  cleared. Now: a looping frame gets one retry with `repeat_penalty` 1.3 (fixed that GIF); if it still loops the
  file is dropped (fail closed, `ocr_unreadable`); the sweep pauses only after 3 failures in a row.

## v2.6.0 — 2026-12-18

**A real image model decides what's nude.** Why: nsfwjs blocked at 0.40 and called cartoons "Hentai" — 5 of the
first 6 numbered blocks were memes/drawings (a purple unicorn, a Mr. Roboto GIF, a coin-flip Porn 0.52 vs Neutral
0.47). Its bigger InceptionV3 model still put a drawing at 95%, and the local Gemma vision model said "not explicit"
even to L'Origine du monde, so neither could judge.

- **Nudity judge: Falconsai/nsfw_image_detection** (ViT trained on photos and drawings, Apache-2.0) via
  `onnxruntime-node`, CPU, ~0.3 s/image, first/middle/last frame for GIFs (`filter/nsfwModel.js`). Blocks at
  `FILTER_NSFW_BLOCK` = 0.85. Pinned model file fetched by the flake into its own store path (343 MB, shipped once);
  path in `GREENBOT_NSFW_MODEL`. Fails closed (not cached, retried) if the model can't load.
- **nsfwjs is log-only**: its scores still appear in reports (`nsfwjs (log only)`) and the log for comparison.
- Nudity blocks are **not hash-blocklisted** (the model is deterministic; a threshold change or `/greenunblock`
  shouldn't fight a permanent entry). Reports show `Nudity model: nsfw NN%`.
- `FILTER_VERSION` 3: the pool is re-checked, but files whose text already passed at v2 reuse the stored reading
  instead of redoing ~9 s of OCR, so the 500-file re-sweep takes minutes, not an hour.
- Tested on the 5 false-positive blocks (all pass now, nsfw ≤0.2%), the 1 nude drawing (blocked at 100%), and 4
  classical paintings (pass — art nudes aren't flagged by this model).
- Flake: onnxruntime's CUDA install step skipped; only its linux-x64 CPU library kept (47 MB, was 548 MB).

## v2.5.1 — 2026-12-17

- **Build:** the app version is stripped from `greenbot-deps` (name and inputs). A version bump used to produce a new
  ~800 MB node_modules that had to be rebuilt and copied to bot-01 in full (~20 min); now only the ~1 MB app changes.


- Filter reports now always state **who / where / when**: poster (mention + ID, or "unknown" for pre-v2.5.0 pool
  files), `#channel`, and post time. Where the message object is gone, channel and time come from the Discord CDN
  source URL (channel ID + upload snowflake). The pool sweep now reports each removed file with its original source
  URL from the save-time log.
- **Numbered blocks:** every reported block gets an ID (`Block #N`, table `blocks` in filter.db) with the hash, reason,
  matched term, source and read text. **`/greenunblock id:<n>`** (owner/admins) lifts a false block: the hash leaves the
  blocklist. Blocklist reset 2026-12-17 (only the confirmed CSAM-ad hash kept).

## v2.5.0 — 2026-12-17

**Ban list and a content filter that reads text. Why: greenbot reposted a text-only image advertising child-abuse
material for sale. It had been saved into his image pool from chat, and nsfwjs (the only check) looks for nudity, so
white text on black passed as "Neutral".**

Added
- **`/greenban @user [reason]`**, `/greenunban @user`, `/greenbans` (owner/admins). A banned user doesn't exist to him:
  no replies, image collection, spam mirror, learning, commands, reactions or roasts, and their messages and images are
  left out of the room context and reply targets the model sees. Every pool image they contributed is deleted and its
  hash blocklisted. Admins, the owner and the bot can't be banned. Stored in `filter.db` (`banned_users`).
- **Text layer in the image filter** (`filter/contentFilter.js` `readImageText`): the local vision model transcribes
  every image at 1024 px (first, middle and last frame for GIFs) and `filter/csamText.js` matches the text. It's a fixed
  pattern list, not model judgement, with tolerance for dodges like `r#pe`, `c.p`, `p e d o` and leetspeak. The model's
  own "involves minors" yes also blocks the image, but doesn't auto-ban.
- **Auto-ban on CSAM sale ads**, in message text or in an image: the poster is greenbanned, the message deleted (if the
  bot has Manage Messages) and a report goes to `FILTER_REPORT_CHANNEL`. Only the sale signature triggers it (an abuse
  term plus a contact or selling term such as Telegram, Zangi or "dm for"). A bare "pedo" or "cp" in chat does not.
- **Pool gate + sweep:** a pool file is only posted once its hash passed the current `FILTER_VERSION` (2). Everything
  saved before this release is re-checked one file at a time in the background (`sweepPool`, every 10 min,
  `POOL_SWEEP_INTERVAL_MS`). Until a file passes it simply isn't posted.

Changed
- **The filter fails closed.** If the image can't be read, the vision model is down or times out, or the filter
  crashes, the image is not kept. Before, each of those meant "allow".
- **Videos are no longer collected** (nothing can look inside them), and existing pool videos are removed by the sweep.
- Images posted by bots (including greenbot himself) are no longer collected.
- Filter reports name the poster, link the message and include the text read from the image.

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

