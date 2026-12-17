// file: src/events/messageCreate.js
import { Events, ChannelType, EmbedBuilder } from 'discord.js';
import { handleAiChat } from '../features/ai/aiHandler.js';
import { collectImage } from '../features/media/imageCollector.js';
import { INTERJECT_ENABLED, INTERJECT_PROB, INTERJECT_COOLDOWN_MS, BEEPY_ID } from '../shared/constants.js';
import { recordMessage, mirrorSpam } from '../features/ai/spamTracker.js';
import { safe } from '../shared/safe.js';
import { logChat } from '../lib/chatLogger.js';

import { isNonTextPayload } from '../shared/isNonTextPayload.js';
import { isReplyToBot } from '../shared/isReplyToBot.js';
import { cooldownOk, roll } from '../shared/probability.js';
import { getRandomImage } from '../features/media/imagePool.js';

import { MYSTIQUE_EVASIVE_LINES } from '../shared/constants.js';
import * as learn from '../features/learn/index.js';
import { getDepth } from '../features/ai/depthTracker.js';
import { isBanned, autoBanForSaleAd } from '../features/moderation/ban.js';
import { matchCsamText } from '../../filter/csamText.js';
import { sendReport } from '../../filter/contentFilter.js';
import { isAdmin } from '../shared/constants.js';



const lastInterjectAt = new Map();
const canInterject = (ch) => (Date.now() - (lastInterjectAt.get(ch) ?? 0)) >= INTERJECT_COOLDOWN_MS;
const markInterject = (ch) => lastInterjectAt.set(ch, Date.now());
// The 2% text summon had no cooldown: 566 of 645 unprompted replies came from it, 140 of them within
// 5 min of the previous one in the same channel (log review 2026-11-23). Same idea as the media cooldown.
const SUMMON_COOLDOWN_MS = Number(process.env.SUMMON_COOLDOWN_MS ?? 20 * 60 * 1000);
const lastSummonAt = new Map();
const canSummon = (ch) => (Date.now() - (lastSummonAt.get(ch) ?? 0)) >= SUMMON_COOLDOWN_MS;

const MEDIA_REPLY_PROB = Number(process.env.REPLY_TO_MEDIA_PROB ?? 0.05);
const MEDIA_REPLY_COOLDOWN_MS = Number(process.env.REPLY_TO_MEDIA_COOLDOWN_MS ?? 8000);
const MEDIA_COOLDOWN_BUCKET = 'media-reply';
const MAIN_CHANNEL_ID = process.env.MAIN_CHANNEL_ID ?? null;

export const name = Events.MessageCreate;
export const once = false;

export async function execute(msg) {
  try {
    if (msg.author?.id === msg.client.user?.id) return; // never reply to itself
    const isBot = msg.author?.bot ?? false;

    // v2.5.0 /greenban: a banned user does not exist to him. Nothing below runs — no reply, no image
    // collection, no spam mirror, no learning.
    if (isBanned(msg.author?.id)) return;

    // v2.5.0: CSAM sale ads in plain text → auto-ban the poster, delete it, report. Only the sale signature
    // (abuse term + contact/selling term) triggers this; a bare insult like "pedo" does not.
    if (!isBot && msg.guild && !isAdmin(msg.author?.id)) {
      const m = matchCsamText(msg.content);
      if (m.saleAd) {
        const actions = await autoBanForSaleAd(msg, `text (${m.term})`);
        await sendReport({ filepath: null, reason: `CSAM sale ad in message text (${m.term}) — poster auto-banned`, sourceUserId: msg.author.id, messageUrl: msg.url, channelId: msg.channelId, postedAt: msg.createdTimestamp, ocrText: msg.content, actions });
        return;
      }
    }

    // Track spam buildup for every non-bot message
    if (!isBot && msg.guild) {
      const { shouldMirrorUnprompted, word } = recordMessage(msg.channel.id, msg.author.id, msg.content ?? '');
      if (shouldMirrorUnprompted && word) {
        const mirrored = mirrorSpam(word);
        await msg.channel.send(safe(mirrored)).catch(() => {});
        logChat(msg.guild?.id ?? null, msg.author.id, msg.author.username, msg.content ?? '', mirrored, { channelId: msg.channel.id, type: 'spam-mirror' }).catch(() => {});
        return;
      }
    }

    // learn/: word counts + did this reply to / laugh at greenbot (no-op when unplugged)
    if (!isBot) learn.observeMessage(msg);

    // Non-blocking side effects
    Promise.allSettled([
      collectImage(msg),
    ]);

    const raw = (msg.content ?? '').trim();
    const inDM = msg.channel?.type === ChannelType.DM;
    const mentioned = msg.mentions?.has?.(msg.client.user) ?? false;
    const repliedTo = await isReplyToBot(msg);

    // Legacy prefix nudge
    if (raw.startsWith('!gb') || /^!\w+/.test(raw)) {
      void msg.reply({
        content: 'Use slash commands now → try **`/health`**, **`/suggest`**.',
        allowedMentions: { parse: [], repliedUser: false },
      });
      return;
    }

    // Tone ON only when targeted
    const targeted = inDM || mentioned || repliedTo;

    // A reply to one of his pool images that is really a command for another bot (an `n.` or `p.` prefix)
    // is not talking to him: 106 of these got a greenbot reply in the logs before 2026-12-09.
    if (repliedTo && !mentioned && !inDM && /^[a-z]{1,2}[.!]\w/i.test(raw)) return;

    // direct reply but not a mention/DM — 10% chance to just ghost them
    // …but never someone he is mid-conversation with (answered in the last 5 min) — v2.4.0
    if (repliedTo && !mentioned && !inDM && getDepth(msg.author.id) === 0 && Math.random() < 0.10) {
      logChat(msg.guild?.id ?? null, msg.author.id, msg.author.username, raw, '(ghosted on purpose)', { channelId: msg.channel.id, type: 'ghost' }).catch(() => {});
      return;
    }

    // "are you a bot" dodge — only fires when the message is directed at greenbot
    if (targeted) {
      const txt = String(msg.content || '');
      if (/\bare you (a )?bot\b|\bare you (a )?human\b/i.test(txt)) {
        const lines = Array.isArray(MYSTIQUE_EVASIVE_LINES) && MYSTIQUE_EVASIVE_LINES.length ? MYSTIQUE_EVASIVE_LINES : ["who's asking?"];
        const evasion = lines[Math.floor(Math.random() * lines.length)];
        void msg.reply(evasion);
        logChat(msg.guild?.id ?? null, msg.author.id, msg.author.username, txt, evasion, { channelId: msg.channel.id, type: 'bot-dodge' }).catch(() => {});
        return;
      }
    }

    // Beepy gets picked on randomly — 10% chance greenbot fires back unprompted
    if (isBot && msg.author.id === BEEPY_ID && !targeted && Math.random() < 0.10) {
      await handleAiChat(msg, false, { useTone: true });
      return;
    }

    // Ambient interjects only on media, never on other bots (loop prevention)
    let interjecting = false;
    const isMain = !MAIN_CHANNEL_ID || msg.channel.id === MAIN_CHANNEL_ID;
    if (!targeted && !isBot && INTERJECT_ENABLED && isNonTextPayload(msg) && msg.guild && canInterject(msg.channel.id) && Math.random() < (isMain ? INTERJECT_PROB : INTERJECT_PROB / 2)) {
      interjecting = true;
      markInterject(msg.channel.id);
    }

    // Unprompted summon — tiny chance to butt into any text message
    if (!targeted && !interjecting && !isBot && msg.guild && raw.length > 0 && canSummon(msg.channel.id) && Math.random() < (isMain ? 0.02 : 0.01)) {
      interjecting = true;
      lastSummonAt.set(msg.channel.id, Date.now());
    }

    if (targeted || interjecting) {
      await handleAiChat(msg, interjecting, { useTone: targeted });
      return;
    }

    // ===== media reaction logic (40%) — unchanged =====
    if (isNonTextPayload(msg)) {
      const cooled = cooldownOk(msg.channelId, MEDIA_REPLY_COOLDOWN_MS, MEDIA_COOLDOWN_BUCKET);
      const lucky = roll(MEDIA_REPLY_PROB);

      if (cooled && lucky) {
        let imageUrls = null;
        const imgPath = await getRandomImage().catch(() => null);
        if (imgPath) imageUrls = [imgPath];

        if (imageUrls?.length) {
          logChat(msg.guild?.id ?? null, msg.author.id, msg.author.username, raw || '[media]', `[image post: ${imageUrls.slice(0, 3).map(u => String(u).split('/').pop()).join(', ')}]`, { channelId: msg.channel.id, type: 'media-image' }).catch(() => {});
          for (const u of imageUrls.slice(0, 3)) {
            try {
              if (typeof u === 'string' && u.startsWith('http')) {
                await msg.channel.send({ embeds: [new EmbedBuilder().setImage(u).setURL(u)] });
              } else {
                await msg.channel.send({ files: [u] });
              }
            } catch {/* ignore */}
          }
        }
      }
    }
  } catch (outer) {
    console.error('HANDLER ERR:', outer);
  }
}
