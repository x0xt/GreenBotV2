# GreenBotV2

A Discord bot built to **not** help you. GreenBot is a paranoid, deadpan shitposter from The Green Web: it reacts to
exactly what you said, then twists it into a conspiracy about the post office, fluoride or the water table. Since v2.4.0
it can run on **Gemini** (`GREENBOT_LLM=gemini`, Flash-Lite by default) with a small local model on CPU as automatic
fallback; without that setting it runs entirely on local hardware, no cloud AI APIs.

> **Warning:** the persona swears, uses slurs and says intentionally hurtful things. Its model is an *abliterated*
> (refusal-removed) build on purpose. Nothing it says is moderated. Deploy it knowing what it is.

---

## How he behaves

| When | What happens |
|---|---|
| @mentioned, replied to, or DMed | Replies through the local model. A plain reply (no @) is ignored 10 % of the time, on purpose. |
| He answered you in the last 5 min | You're mid-conversation: no random ghosting or "k.", and he keeps the bit going instead of starting over. He remembers the last 8 exchanges per channel, labelled by who said what. |
| Ruthless turn (~15 %, learned per person) | He drops the conspiracy act and roasts you personally; on Gemini he also looks at your profile picture. No slurs, nothing about race, religion, sexuality or disability. |
| Anyone posts text | 2 % chance he butts in (1 % outside the main channel), at most once per 20 min per channel. |
| Anyone posts media | 5 % chance he interjects about it (half outside the main channel), 30-min cooldown. Separately, a small chance he answers with a random image from his pool. |
| Someone spams | He mirrors their spam back at them instead of calling the model. |
| "are you a bot?" | Evasive non-answer, no model call. |
| Prompt-injection attempts ("ignore previous instructions", "you are now…") | Brushed off ("nice try"), never reach the model. |
| Words like AI / bot / LLM in his own reply | Swapped for random insults. |
| Message-count milestones (100 / 250 / 1000) | An easter-egg follow-up message. |

He also brushes people off at random (4 % "k." / "lol"), attaches a random pool image to ~3 % of replies, has a
0.01 % chance to write a novel instead of a line, and
the longer one person keeps talking to him in a session, the weirder (higher temperature, longer) he gets.

## How a reply is built

1. **Context.** The model gets, on top of the persona:
   - his last 4 back-and-forths in that channel (forgotten after 30 min of quiet),
   - the **last 12 human messages in the channel** from the past 15 min (6 for butt-ins), so he reacts to the room,
   - **the message being replied to** (who said it, what it said, and its image if it had one).
2. **Vision.** Images (and the first frame of GIF uploads) go to the model natively. Each is shrunk to fit **512 px**
   first: full-size photos cost ~10× the tokens and ~10× the time on CPU for no better jokes. Text in images (labels,
   captions) reads fine at 512 px; small low-res memes are beyond a 2B model.
3. **Hook.** Some replies get one concrete thing to tie the reply to: one of ~26 obsessions (the DMV, grain silos,
   ham radio, the water table…), never the same twice in a row in a channel, or the person's own pet topic
   (see *Learning* below). Telling a small model "this one: tie it to X" works far better than a persona that says
   "mention your obsessions rarely". That made him repeat the same three.
4. **Model.** `ollama /api/chat`, thinking off, with a random token budget and temperature that scale with how deep
   the conversation is.
5. **Best of 3** (`candidates.js`, `persona.js`). He drafts up to 3 replies and sends the most GREENBOT one.
   - Draft 1 is the model's own pick. Drafts 2–3 each get a joke shape: a hint at the end of the prompt (accuse
     them of something specific, one fake fact with a random company and year, a deadpan instruction…) **and an
     opener the draft must start with** ("you", "in 1967,", "go", "says the guy who"…). Text drafts use Ollama's raw
     mode with the Gemma 4 turn format so the opener can be prefilled. That is what stops a 2B model opening every
     reply with "X is …". Image drafts go through the chat API (hint only).
   - The persona comes from `persona.js`: Modelfile7's text with two template-teaching examples swapped for four
     other joke shapes. With `GREENBOT_BEST_OF=1` the Modelfile's own persona is used, exactly as before v2.3.0.
   - A cheap scorer picks: it rewards reacting to their actual words, numbers and names, and talking to *them*. It
     punishes the "X is/means a lie/signal…" template, vague filler, parroting, reciting the hint, pasting a persona
     example, and anything said in the server's last ~60 replies. Drafts 2–3 reuse the cached prompt (~1 s each on
     CPU); a good draft ships early.
6. **Shaping.** Lowercase by default; sometimes ALL CAPS; rarely sPoNgEcAsE. Trimmed to a full sentence.

Every model call writes one journal line, so "did he see the image?" is a grep, not a guess:

```
LLM: targeted room reply learn case=lower length=normal heat=cool hook=obsession obsession=grain silos img prompt=742tok eval=2.1s total=3.0s
PICK: 2.5 [number,proper1,you] of 2 (2.5/0.5) shape="one fake fact about it involving the Postal Service and the year 1937" pre="in 1937,"
```

## Learning (`src/features/learn/`)

GreenBot learns **per person what lands**, without putting any memory into the prompt. The idea is that the body
remembers, not the brain: a 2B model can't handle piles of remembered text, so the code adjusts the odds instead.

- Every model reply has four knobs: **case** (lower/upper), **length** (shorter/normal/longer), **hook** (none /
  obsession / their topic) and **bite** (normal / ruthless). (A **heat** knob — temperature — was dropped in v2.4.0: after
  195 scored replies its arms were within 3 points of each other.)
- 10 minutes later the reply is scored. It's a **hit** if any human reacted to it or replied to it, or the person he
  answered laughed (lol, lmao, 💀, 😭…) within 3 minutes. Otherwise it's a miss. A reply that only tells him off
  ("stfu", "nobody asked") makes it a miss whatever else happened.
- Hits and tries are kept per person and server-wide. Picks start at the old fixed odds and lean toward what has worked
  for that person. A newcomer borrows the server's record until they have about 8 scored replies of their own. Losing
  options still come up sometimes, so he keeps trying things.
- **Their topic:** once someone has said 200+ words, the words they use far more than everyone else become a hook, e.g.
  `[they always talk about "valorant" — tie it to that]`. Only word *counts* are kept (top 200 per person), never
  sentences. Each word counts once per message; slurs, filler and keyboard mash ("ooooo", "hahaha") are never topics.

It's a self-contained folder: the rest of the bot imports only `learn/index.js`, from three call sites. **Off switches:**
create `$DATA_DIR/learn.off` (takes effect within 10 s, no restart), or set `LEARN_ENABLED=0`. Five errors in a row inside
it turn it off until restart. Off means the bot behaves exactly as it did without it. See what it has learned:

```bash
DATA_DIR=/path/to/data node scripts/learn-report.mjs [userId]
```

---

## Slash commands

| Command | Who | What |
|---|---|---|
| `/roast @user` | anyone | GreenBot goes after someone (30 s cooldown). |
| `/suggest` | anyone | Posts a suggestion to the suggestions channel. |
| `/health` | anyone | Bot + Ollama status and queue. |
| `/uptime` | anyone | Time since last restart. |
| `/todo` | owner | Creates a to-do item in the to-do channel. |
| `/stats` | admin | Usage since last restart. |
| `/depth @user` | admin | How far into the escalation someone is. |
| `/lobotomy` | owner / admin | Restarts the bot. |
| `/greenban @user [reason]` | owner / admin | GreenBot ignores them completely; their pool images are purged. |
| `/greenunban @user` | owner / admin | Lifts a greenban. |
| `/greenbans` | owner / admin | Lists who's banned. |
| `/greenunblock id:<n>` | owner / admin | Lifts a false filter block (`Block #n` in the report channel) for good. |

Old `!gb` prefix commands just point people at the slash commands.

## Image pool and content filter

GreenBot downloads images posted in the server into a pool (max 500, oldest pruned) that he re-posts from.
Nothing goes into the pool unchecked (v2.7.0):

1. The image is downloaded into `medias/incoming/` and put in a **queue** (`filter/queue.js`). One worker checks one
   image at a time, oldest first; only images that pass are moved into `medias/pool/`. The queue survives restarts.
2. Its MD5 is checked against the hash blocklist. Videos are not collected (nothing here can look inside them).
3. **Two nudity models** look at up to 8 frames each (`filter/verdict.js` decides):
   [Falconsai](https://huggingface.co/Falconsai/nsfw_image_detection) (ONNX, main judge) blocks on its own at 85 %;
   [nsfwjs](https://github.com/infinitered/nsfwjs) InceptionV3 only counts when it agrees (Falconsai ≥ 50 % and nsfwjs
   Porn+Hentai ≥ 80 %). nsfwjs alone never blocks: it calls cartoons and skin-toned memes porn.
4. **Text layer:** the local vision model reads any text in the image and `filter/csamText.js` matches it. A CSAM sale
   ad gets the poster greenbanned and the message deleted.

Anything the models can't judge (model down) is retried with backoff and dropped after 8 tries: the filter fails
closed. Every pool image is hash-checked again before it is posted, and files are only posted once they passed the
current `FILTER_VERSION` (a background sweep re-checks older ones). Blocks are logged to `data/filter.db` and reported
as **Block #N** to `FILTER_REPORT_CHANNEL`; `/greenunblock id:N` lifts a false one for good (child-abuse blocks can't be
lifted). The queue logs `[filter-queue] depth=…` hourly and pings the report channel if it is 300 deep or 12 h behind.

`scripts/filter-eval.mjs <files>` scores images with both models without touching the database.
`tests/fixtures/manifest.json` is the regression set: every confirmed false block goes in there.
There is a stub for Thorn Safer / PhotoDNA hash matching.

## Keeping it current

Dependabot opens one grouped PR a week (Saturday) for minor/patch npm updates — nsfwjs, onnxruntime, tfjs included —
which **auto-merges once CI passes**. CI is `nix flake check`: both packages build, and every test runs with the real
models, including the filter regression set. Major updates wait for a human. `model-watch` checks Hugging Face weekly
for a new Falconsai file and opens a PR (not auto-merged). The fleet's Sunday `nix flake update` then ships main to
bot-01. Run the tests locally with `nix flake check -L`.

## What it stores

Everything below stays on the host. **With `GREENBOT_LLM=gemini`**, what the model reads each turn goes to Google's
Gemini API: the message, the last ~10 human messages in the channel (15 min), recent conversation history, any image,
and on ruthless turns the person's profile picture. Use a **paid-tier** key: Google does not use paid-tier prompts for
training. Without it, nothing is sent anywhere except Discord and the local Ollama.

| What | Where | Contents |
|---|---|---|
| Chat log | `logs/guilds/<guild>.log`, `logs/dm/<user>.log` | Every exchange with GreenBot: username, message, his reply. Bots excluded. |
| Learning | `data/learn.json` | Per user ID: hit/try counts per knob, and their top 200 words with counts, from **all** their messages in the server. |
| Image pool | `medias/pool/` | Up to 500 images downloaded from the server. |
| Filter log | `data/filter.db` | Blocked image hashes, source URLs, both models' scores, the filter queue. |
| Filter queue | `medias/incoming/` | Images waiting to be checked; deleted or moved into the pool once checked. |
| Milestones | `data/milestones.db` | Message counts per user (for the easter eggs). |
| Suggestions / to-dos | `data/suggestions.json`, `data/todo/` | What was submitted, by whom. |

Conversation history, room context and depth counters live in memory only and reset on restart.
`privacy_policy.md` predates several of these (learning, room context) and needs updating to match this table.

---

## Running it

### Requirements

- An x86_64 Linux host. **CPU is enough**: on 6 vCPUs, ~1–2 s per text reply and ~4 s with an image.
  More cores make reading the prompt faster, up to the number of physical cores.
- ~8 GB RAM for the model (it's kept loaded permanently) plus ~1 GB for the bot.
- [Ollama](https://ollama.com) with vision support.
- A Discord bot with intents: `Guilds`, `GuildMessages`, `MessageContent`, `GuildMessageReactions`, `DirectMessages`,
  `GuildMembers`.

### The model

The persona is `LLM/modelfile/Modelfile7`, built on
[`huihui_ai/gemma-4-abliterated:e2b`](https://ollama.com/huihui_ai/gemma-4-abliterated) (Gemma 4 E2B, vision included):

```bash
ollama pull huihui_ai/gemma-4-abliterated:e2b
# Modelfile7 has `num_gpu 30` for a GPU; on CPU replace it with `num_thread <cores>`
ollama create greenbot -f LLM/modelfile/Modelfile7
```

Keep it loaded (`OLLAMA_KEEP_ALIVE=-1`) or the first reply after idle pays the load time. After changing the
Modelfile, `ollama stop greenbot` before recreating it, or the old pinned copy keeps answering.

### Environment

| Variable | Needed | What |
|---|---|---|
| `DISCORD_TOKEN`, `CLIENT_ID` | yes | Bot token and application id. |
| `OWNER_ID`, `ADMIN_IDS` | yes / no | Comma-separated user ids for owner/admin commands. |
| `DISCORD_GUILD_ID` | yes | Server to register slash commands in. |
| `OLLAMA_HOST`, `MODEL` | no | Default `http://127.0.0.1:11434`, `greenbot`. |
| `SUGGEST_CHANNEL_ID`, `SUGGEST_COMPLETED_CHANNEL_ID` | for `/suggest` | Where suggestions go. |
| `TODO_CHANNEL_ID`, `TODO_COMPLETED_CHANNEL_ID` | for `/todo` | Where to-dos go. |
| `FILTER_REPORT_CHANNEL` | no | Where blocked images are reported. |
| `MAIN_CHANNEL_ID` | no | Channel where butt-ins are twice as likely. |
| `DATA_DIR` | no | Default `./data`. |
| `SUMMON_COOLDOWN_MS`, `REPLY_TO_MEDIA_PROB`, `REPLY_TO_MEDIA_COOLDOWN_MS` | no | Tuning for unprompted replies. |
| `LEARN_ENABLED` | no | `0` turns learning off. |
| `GREENBOT_LLM` | no | `gemini` = Gemini first, local Ollama as fallback for any failed call. Unset = local only. |
| `GEMINI_API_KEY` | with gemini | Paid-tier key (see *What it stores*). |
| `GEMINI_MODEL` | no | Default `gemini-3.5-flash-lite`. |
| `GEMINI_THINKING_LEVEL` | no | Default `low`. Thinking counts against the output cap, which is set to 1024 for that reason. |
| `GREENBOT_BEST_OF` | no | Drafts per reply, default `3`. `1` = one chat call with the Modelfile persona, exactly as before v2.3.0. |
| `ABOUT_FAQ_*`, `ABOUT_SERVER_ID` | no | The "what is this server about" auto-reply. |

### Local / plain Node

```bash
npm install              # Node 22; builds tfjs-node and sharp
npm run deploy           # register slash commands
npm start                # run from a writable dir: it uses ./data ./logs ./medias ./memory
```

### Nix (how it runs in production)

`flake.nix` builds two packages: `greenbot-deps` (node_modules, ~800 MB, rebuilt only when `package-lock.json`
changes) and `greenbot` (the code, ~1 MB, plus a wrapper that seeds the state directory on first run). A separate
NixOS config takes this flake as an input and runs `greenbot` as a systemd service from a state directory, next to a
pinned Ollama. Shipping a change: push here → update the flake input there → deploy. Only the code layer is rebuilt.

```bash
nix build .#greenbot
cd /var/lib/greenbot && /path/to/result/bin/greenbot
```

---

## Repo layout

```
src/
  index.js                 client, intents, event + command loading
  events/                  messageCreate (all triggers), messageReactionAdd, interactionCreate, …
  commands/                slash commands
  features/ai/             aiHandler (builds every reply), candidates (best-of-N + scorer), persona, channelContext, obsessions, ollamaClient, tone, history, depth
  features/learn/          per-person learning (self-contained; see above)
  features/vision/         image download + 512 px shrink for the model
  features/media/          image pool collector + picker
  features/faq/            "what is this server about" auto-reply
  shared/                  constants, cooldowns, probabilities
filter/                    content filter: queue, nudity models + verdict, text layer, blocklist DB
scripts/filter-eval.mjs    score images with the filter models (tuning, checking a false block)
tests/                     node:test suites + the filter regression set (run by `nix flake check`)
LLM/modelfile/             Modelfile7 (current persona) + earlier experiments
scripts/learn-report.mjs   what learn/ has figured out
greenbot-image-service/    legacy Go image-generation service, not used by the current bot
```

## Model history

llama3.2 3b → dolphin3:8b → qwen3.5-abliterated 9b → gemma4 e4b on a GPU → **abliterated gemma4 e2b on CPU**
(current). Bigger models lost blind taste tests to e2b. deepseek-r1 (thinking eats the token budget), dolphin3-abliterated
and qwen3-abliterated 8b were tested and rejected. With Gemma 4, `think: false` is mandatory: thinking is on by default
and eats the whole budget.

**v2.4.0: Gemini 3.5 Flash-Lite**, with the local e2b as fallback. Tested on 24 real log prompts against the live
replies: on-topic far more often, ~0.6 s instead of ~6 s, 0 safety blocks with safetySettings OFF. Its persona
(`src/features/ai/personaGemini.js`) is x0xt's XML prompt, tuned: his first version put a year + county office + slang
word in ~20/24 replies. Gemini 4 Hydrogen was tried: slower (~2.5 s), ignores temperature, and its thinking overran a
350-token cap. Repetition penalties are rejected by Flash-Lite (400).

## License

[MIT](./LICENSE) · by x0xt
