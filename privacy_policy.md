# Privacy Policy for GreenBot

**Effective date: December 9, 2026** (replaces the policy of April 14, 2026)

This policy explains what GreenBot ("the Bot") collects when it runs in a Discord server ("the Service"), what it does
with it, and how to get it removed. It describes the Bot as it actually runs. Where an earlier version of this policy
promised something the Bot no longer does, this version says so.

## The short version

- Everything stays on the private server that hosts the Bot. Nothing is sold, shared with third parties, or sent to
  any outside AI service. The language model runs on that server.
- **Some data is collected from everyone in the server, not only from people who talk to the Bot:** images people
  post and per-person word counts (see section 1). The April 2026 policy said collection
  was "opt-in by interaction". That stopped being true and is withdrawn.
- The full text of conversations is kept only for exchanges **with** the Bot.
- To see or delete what is stored about you, contact the Bot Owner (section 5).

## 1. What is collected

**From everyone in a server where the Bot is present**

| Data | What exactly | Why |
|---|---|---|
| Images you post | Images, GIFs and short videos posted in the server may be downloaded to a local pool (max 500 files, oldest deleted first) after an automated content check. | The Bot re-posts random pool images as a joke. |
| Word counts | Your user ID and the words you use most (up to 200 words, each with a count), from your messages in the server. Common words are ignored. **No sentences or message text are stored this way.** | So the Bot can occasionally joke about the things you talk about most. |
| Recent channel messages (in memory only) | The last few messages in a channel, held in memory for up to 15 minutes and never written to disk. | So replies fit the conversation. Lost on every restart. |

**From people who interact with the Bot** (mention it, reply to it, DM it, or are replied to by it)

| Data | What exactly | Why |
|---|---|---|
| Chat log | Your username, your message, and the Bot's reply, with date and channel. | Lets the Bot Owner review and improve the Bot. |
| Message counts | Your user ID and how many times the Bot has replied to you. | Easter-egg messages at 100 / 250 / 1,000. |
| Reply feedback | Per user ID: whether the Bot's replies to you got a reaction, a reply, or a laugh, counted per reply style (e.g. caps or not, short or long). No message text. | The Bot learns which kind of reply lands with whom. |
| Short-term conversation (in memory only) | The last few exchanges in a channel, for up to 30 minutes, never written to disk. | Multi-message conversations. Lost on every restart. |

**From people who use commands**

- `/suggest`: your suggestion text, username and user ID are stored and posted to a suggestions channel.
- `/todo` (owner only), `/roast`, `/health`, `/stats`, `/depth`, `/uptime`, `/lobotomy`: used to run the command.
  `/roast` sends the target's name to the local model like any other message.

**Content checks on images**

Images considered for the pool are checked by a local image classifier (nsfwjs) and against a list of blocked image
hashes. For blocked images, the hash, source URL and classifier result are logged so the same file is never saved
again. Blocked images themselves are not kept.

## 2. How it is used

Only to run the Bot: generating replies, running commands, re-posting pool images, the features listed above, and
debugging. Data is not used for advertising, not sold, not used to train AI models, and not combined with data from
outside the server.

Messages and images are processed by a language model running on the Bot's own server. They are not sent to any AI
company.

## 3. Where it is stored and for how long

All data is stored in files on the private server that hosts the Bot. Access is limited to the Bot Owner and the
server's administrators.

| Data | Kept |
|---|---|
| Image pool | Until pushed out by newer images (500-file limit), or removed on request. |
| Chat log | Until removed by the Bot Owner or on request. |
| Message counts, word counts, reply feedback | Until removed on request. Word lists keep only your top 200 words, so words you stop using fall off as new ones come in. |
| Suggestions | Until removed by the Bot Owner or on request. |
| In-memory context | 15–30 minutes, and gone on every restart. |

No online service can be guaranteed 100 % secure; reasonable measures are taken to protect the server.

## 4. Earlier collection

Versions of the Bot before April 2026 kept a per-user "memory" file of message snippets with a `/mem` command. That
feature, and `/mem`, no longer exist.

## 5. Your choices

- **See or delete your data:** message or mention the Bot Owner (below) and say what you want removed: your chat-log
  entries, counts, word list, feedback, suggestions, or specific images. Removal is done by hand, normally within a
  few days.
- **Stop collection:** avoiding the Bot stops chat logging, message counts and reply feedback. Image and word-count
  collection applies to everyone in the server; to be excluded from those, ask the Bot Owner.
- Server administrators can remove the Bot from a server at any time.

## 6. Changes

This policy will be updated when the Bot's data handling changes. Significant changes are announced in the Discord
server and recorded in the repository history.

## 7. Contact

Bot Owner: **whoq**, by direct message or by mentioning them in the GreenWeb server
(https://disboard.org/server/584690946785017856).
