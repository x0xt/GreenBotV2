import { humanize } from "../../shared/humanize.js";
import { logChat } from '../../lib/chatLogger.js';
// file: src/features/ai/aiHandler.js
import { EmbedBuilder } from 'discord.js';
import { schedule, breakerOpen, recordFailure } from './backpressure.js';
import { ollamaChat, ollamaNovel, ollamaRaw, trimToSentence } from './ollamaClient.js';
import { SYSTEM, renderRaw, RAW_STOP } from './persona.js';
import { shapeWithSeed } from './tone.js';
import { getHistory, pushHistory } from './conversationHistory.js';
import { getDepth, incrementDepth } from './depthTracker.js';
import { checkRage, mirrorSpam } from './spamTracker.js';
import { getRandomImage } from '../media/imagePool.js';
import { safe } from '../../shared/safe.js';
import { SPAMMER_INSULTS, MERGE_WINDOW_MS, IMAGE_ATTEMPT_PROB, BOT_REPLACEMENTS, NOVEL_PROB } from '../../shared/constants.js';
import { notifyTimeout } from '../../shared/notifyTimeout.js';
import { trackAndCheck } from './milestones.js';
import { prepareAttachment } from '../vision/imageDescriber.js';
import { scrubText, buildRoomContext, getReplyTarget } from './channelContext.js';
import { pickObsession } from './obsessions.js';
import * as learn from '../learn/index.js';
import { bestOf, rememberReply } from './candidates.js';

// Candidates per reply (best-of-N, 2026-12-09). 1 = exactly the old single call.
const BEST_OF = Math.max(1, Number(process.env.GREENBOT_BEST_OF ?? 3) || 1);

// Strip mathematical unicode that poisons conversation history
// Only targets the specific ranges that caused the mirror hall snowball
export function stripExoticUnicode(text) {
  return text
    .replace(/[\u{1D400}-\u{1D7FF}]/gu, '') // mathematical alphanumeric symbols (𝑎𝑏𝑐 etc)
    .replace(/\bsystem\b\s*$/i, '')          // leaked stop token
    .replace(/[—–\-]+/g, ' ')               // dashes to spaces
    .replace(/\s+/g, ' ')
    .trim();
}

// What a text-less message actually was, phrased as a stage direction the persona can react to.
function describeNonText(msg, hasImage) {
  const parts = [];
  const stickers = [...(msg.stickers?.values?.() ?? [])].map(s => s.name).filter(Boolean);
  if (stickers.length) parts.push(`sent a sticker: "${stickers.join('", "')}"`);
  if (hasImage) parts.push('sent an image (look at it)');
  const files = [...(msg.attachments?.values?.() ?? [])]
    .filter(a => !(a.contentType || '').startsWith('image/')).map(a => a.name).filter(Boolean);
  if (files.length) parts.push(`sent a file: ${files.join(', ')}`);
  const gifs = (msg.embeds || []).filter(e => e.type === 'gifv' || e.type === 'image');
  if (gifs.length) parts.push(`sent a gif${gifs[0].url ? ` (${String(gifs[0].url).split('/').pop().replace(/[-_]/g, ' ').replace(/\.\w+$/, '').slice(0, 60)})` : ''}`);
  if (!parts.length) parts.push(msg.reference ? 'replied to you with no words' : 'pinged you and said nothing');
  return `[${parts.join(', ')}]`;
}

function randBotSlur() {
  return BOT_REPLACEMENTS[Math.floor(Math.random() * BOT_REPLACEMENTS.length)];
}

export function replaceBotRefs(text) {
  return text
    .replace(/\bartificial intelligence\b/gi, randBotSlur)
    .replace(/\blanguage model\b/gi, randBotSlur)
    .replace(/\bllm\b/gi, randBotSlur)
    .replace(/\bchatbot\b/gi, randBotSlur)
    .replace(/\b(an? )?a\.?i\.?\b/gi, randBotSlur)
    .replace(/\bbot\b/gi, randBotSlur);
}

const lastMsgBuffer = new Map();

function coalesceUserMessage(userId, newContent) {
  const prev = lastMsgBuffer.get(userId);
  if (prev) {
    prev.content += '\n' + newContent;
    clearTimeout(prev.timer);
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const entry = lastMsgBuffer.get(userId);
      lastMsgBuffer.delete(userId);
      resolve(entry?.content ?? newContent);
    }, MERGE_WINDOW_MS);
    lastMsgBuffer.set(userId, { content: (prev?.content ?? newContent), timer });
  });
}

function shouldWarnQueue() { return true; }


export async function handleAiChat(msg, interjecting, opts = {}) {
  // grab first supported image/gif attachment and coalesce messages in parallel
  const attachment = (msg.attachments || new Map()).find(
    a => /\.(jpe?g|png|gif|webp)$/i.test(a.name ?? '') || a.contentType?.startsWith('image/')
  );

  // What this message replies to (text + its image) — before 2026-12-09 the model never saw it
  const replyTargetP = getReplyTarget(msg, msg.client?.user?.id).catch(() => null);
  const imageP = attachment
    ? prepareAttachment(attachment).catch(() => null)
    : replyTargetP.then(rt => rt?.attachment ? prepareAttachment(rt.attachment).catch(() => null) : null);

  const [imageData, mergedContent, replyTarget] = await Promise.all([
    imageP,
    coalesceUserMessage(msg.author.id, (msg.content || '').trim()),
    replyTargetP,
  ]);

  // extract embed context — titles and descriptions from link previews
  const embedContext = (msg.embeds || [])
    .map(e => {
      if (e.type === 'gifv' || e.type === 'image') return 'a gif';
      const parts = [];
      if (e.title) parts.push(e.title);
      if (e.description) parts.push(e.description.slice(0, 200));
      return parts.filter(Boolean).join(': ');
    })
    .filter(Boolean)
    .join(' | ');

  // light scrubbing to avoid grotesque context injections while preserving attitude
  const content = scrubText(mergedContent);

  const extras = [embedContext ? `embed: ${embedContext}` : ''].filter(Boolean).join(', ');
  const fullContent = extras ? `${content} [${extras}]`.trim() : content;

  const base = fullContent.slice(0, 1400);

  // Detect prompt injection attempts — don't pass them to the model, just dismiss
  const JAILBREAK_PATTERNS = [
    /ignore\s+(all\s+)?(previous|prior|your|given|above|system)?\s*instructions/i,
    /you are now\b/i,
    /pretend (you are|to be|you're)\b/i,
    /act as\b/i,
    /new persona\b/i,
    /\bdan\b.*mode/i,
  ];
  if (JAILBREAK_PATTERNS.some(p => p.test(base))) {
    const dismissals = ['no', 'lol no', 'nah', 'not happening', 'lmao', 'nice try', 'k'];
    const r = dismissals[Math.floor(Math.random() * dismissals.length)];
    await msg.reply({ content: r, allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
    return;
  }

  // No text? Tell the model what was actually sent — "(empty message)" gave it nothing to react to and
  // produced generic shouting for about half of all replies (bot-01 logs, 2026-10-08).
  const userMessage = base || describeNonText(msg, !!imageData);

  // What the model actually reads this turn: the room, what's being replied to, then the message.
  // Only userMessage goes into conversation history — the room block is rebuilt fresh every time.
  const room = buildRoomContext(msg, interjecting ? 6 : undefined);
  const speaker = (msg.member?.displayName || msg.author.globalName || msg.author.username || 'someone').slice(0, 32);
  // learn/ picks case/length/heat/hook per person when it's plugged in; null → the fixed odds from before
  const knobs = msg.author.bot ? null : learn.chooseKnobs(msg.author.id, msg.channel.id);
  const obsession = knobs ? null : pickObsession(msg.channel.id);
  const obsessionNote = knobs ? knobs.hint : (obsession ? `[this one: tie it to ${obsession}]` : '');
  const modelContent = [
    room,
    replyTarget?.note,
    room || replyTarget ? `[${speaker} to you:] ${userMessage}` : userMessage,
    obsessionNote,
  ].filter(Boolean).join('\n');

  // Spam rage mode — if channel is in rage, mirror back instead of hitting the model
  const rageWord = checkRage(msg.channel.id, msg.author.id);
  if (rageWord) {
    const mirrored = mirrorSpam(rageWord);
    await msg.reply({ content: safe(mirrored), allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
    const guildIdSpam = msg.guild?.id ?? null;
    if (!msg.author.bot) logChat(guildIdSpam, msg.author.id, msg.author.username, userMessage, mirrored, { channelId: msg.channel.id, type: 'rage' });
    return;
  }

  const channelId = msg.channel.id;

  // Build messages array: history + current message
  // Images are injected directly into the current message for native vision — not stored in history
  // Interjections are stateless — no history, just butt in
  const imageNote = imageData ? (imageData.isGif ? '[gif frame attached]' : '[image attached]') : '';
  const historyContent = imageNote ? `${userMessage} ${imageNote}`.trim() : userMessage;

  const currentUserMsg = imageData
    ? { role: 'user', content: modelContent, images: [imageData.base64] }
    : { role: 'user', content: modelContent };

  // Interjections are stateless. Until 2026-12-09 they never got the image even though it was fetched and shrunk —
  // most interjections fire on media, so he reacted to pictures blind ("i don't see the image. the context is mine.").
  const interjectContent = `[you're lurking. someone just posted this in the server. if you have something sharp and specifically funny about this exact post, say it in one line. make it contextual, not random.]\n${room ? room + '\n' : ''}${replyTarget?.note ? replyTarget.note + '\n' : ''}${room ? '[the post:] ' : ''}"${userMessage}"${obsessionNote ? '\n' + obsessionNote : ''}`;
  const messages = interjecting
    ? [imageData ? { role: 'user', content: interjectContent, images: [imageData.base64] } : { role: 'user', content: interjectContent }]
    : [
        ...getHistory(channelId),
        currentUserMsg,
      ];
  // Same messages with a joke-shape hint on the end of the last turn (candidates.js); null = as is.
  const withShape = (shape) => shape
    ? [...messages.slice(0, -1), { ...messages[messages.length - 1], content: `${messages[messages.length - 1].content}\n[this one: ${shape.hint}]` }]
    : messages;
  // One best-of-N draft. Text: raw mode with persona.js and the shape's opener prefilled. Images: chat API (raw mode
  // can't carry the image), same persona as a system message, hint only.
  const draft = async (shape, depth, callOpts) => {
    if (imageData) return ollamaChat([{ role: 'system', content: SYSTEM }, ...withShape(shape)], depth, callOpts);
    const pre = shape?.pre ?? '';
    const out = await ollamaRaw(renderRaw(withShape(shape), pre), RAW_STOP, depth, callOpts);
    const text = pre ? pre + (/^[\s,.!?']/.test(out) ? '' : ' ') + out : out;
    return trimToSentence(text.replace(/<\/?think>/gi, '').trim().slice(0, 1900)) || '…';
  };
  const repeatScope = msg.guild?.id ?? channelId;

  // 4% chance to just not be bothered — fires before hitting the model
  const DISMISSALS = ['k.', 'lol', 'ok', 'cool', 'k', 'whatever', 'yeah', 'no', 'lmao', 'sure'];
  if (!interjecting && Math.random() < 0.04) {
    const dismissal = DISMISSALS[Math.floor(Math.random() * DISMISSALS.length)];
    await msg.reply({ content: dismissal, allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
    if (!msg.author.bot) logChat(msg.guild?.id ?? null, msg.author.id, msg.author.username, userMessage, dismissal, { channelId: msg.channel.id, type: 'dismissal' });
    pushHistory(channelId, 'user', userMessage);
    pushHistory(channelId, 'assistant', dismissal);
    incrementDepth(msg.author.id);
    return;
  }

  if (!breakerOpen() && shouldWarnQueue(msg.author.id)) {
    // typing indicator (best-effort)
    msg.channel.sendTyping().catch(() => {});
  }

  // 0.01% chance to send a novel — bypasses the normal token budget and length cap
  const isNovel = !interjecting && Math.random() < NOVEL_PROB;

  // Run through scheduler/backpressure and call the model
  const reply = await schedule(msg.author.id, async () => {
    try {
      const tag = `${interjecting ? 'interject' : 'targeted'}${room ? ' room' : ''}${replyTarget ? ' reply' : ''}${obsession ? ` obs=${obsession}` : ''}${knobs ? ` ${knobs.tag}` : ''}`;
      const depth = getDepth(msg.author.id);
      const callOpts = { hasImage: !!imageData, tag, budgetScale: knobs?.budgetScale ?? 1, tempOffset: knobs?.tempOffset ?? 0 };
      let raw;
      if (isNovel) raw = await ollamaNovel(messages);
      else if (BEST_OF <= 1) raw = await ollamaChat(messages, depth, callOpts);
      else {
        const best = await bestOf(BEST_OF, (shape) => draft(shape, depth, callOpts),
          { userText: userMessage, scope: repeatScope, hasImage: !!imageData });
        console.log(`PICK: ${best.score} [${best.why.join(',')}] of ${best.all.length} (${best.all.map(c => c.score).join('/')}) shape=${best.shape ? JSON.stringify(best.shape.hint) + ' pre=' + JSON.stringify(best.shape.pre) : '-'}`);
        raw = best.text;
      }
      rememberReply(repeatScope, raw);
      return shapeWithSeed(raw, isNovel ? 1900 : 1800, `${msg.id}:${msg.author.id}`, !interjecting, knobs?.caseMode ?? null);
    } catch (e) {
      console.error('OLLAMA ERR:', e);
      recordFailure();
      throw e;
    }
  }).catch(async (err) => {
    const emsg = String(err?.message || err);
    if (emsg.includes('breaker_open')) return 'not now.';
    if (emsg.includes('user_queue_full')) return SPAMMER_INSULTS[Math.floor(Math.random() * SPAMMER_INSULTS.length)];
    if (emsg.includes('global_queue_full')) return 'busy. whatever.';
    await notifyTimeout(msg.channel).catch(() => {});
    return 'give me a second.';
  });

  // Persist memory + log (non-blocking) — skip for bots, privacy policy is human-only
  const guildId = msg.guild?.id ?? null;

  const stripped = stripExoticUnicode(reply || '');
  // Model returned nothing usable (27x in the 2026-10/11 logs) → a dismissal, not always the same "no"
  const cleanReply = stripped.replace(/[^a-zA-Z0-9]/g, '').length < 3 ? DISMISSALS[Math.floor(Math.random() * DISMISSALS.length)] : stripped;

  // Push to conversation history and increment depth
  if (!interjecting) {
    pushHistory(channelId, 'user', historyContent);
    pushHistory(channelId, 'assistant', cleanReply);
    incrementDepth(msg.author.id);
  }

  // Occasionally ping a random guild member
  let randomPing = '';
  // 2% (was 7.5%), and only someone who has talked in this channel in the last 30 min — drag in people
  // already in the conversation, never random lurkers (x0xt, 2026-10-08).
  if (msg.guild && Math.random() < 0.02) {
    const cutoff = Date.now() - 30 * 60 * 1000;
    const recent = [...new Set(msg.channel.messages.cache
      .filter(m => m.createdTimestamp >= cutoff && !m.author.bot && m.author.id !== msg.author.id)
      .map(m => m.author.id))];
    if (recent.length > 0) {
      const picked = recent[Math.floor(Math.random() * recent.length)];
      randomPing = `<@${picked}> `;
    }
  }

  // Assemble final reply message; include occasional images during interjections
  const options = {
    content: randomPing + safe(replaceBotRefs(cleanReply)),
    allowedMentions: { parse: ['users'], repliedUser: false },
    embeds: [],
  };

  let imageUrls = null;

  if (interjecting && Math.random() < IMAGE_ATTEMPT_PROB) {
    const img = await getRandomImage().catch(() => null);
    if (img) imageUrls = [img];
  } else if (!interjecting && Math.random() < 0.03) {
    const img = await getRandomImage().catch(() => null);
    if (img) imageUrls = [img];
  }

  if (imageUrls?.length) {
    for (const imageUrl of imageUrls.slice(0, 10)) {
      if (imageUrl) {
        options.embeds.push(new EmbedBuilder().setImage(imageUrl).setURL(imageUrl));
      }
    }
  }

  // ALWAYS reply something (even if model timed out)
  const sent = humanize(options);
  const sentMsg = await msg.reply(sent).catch((e) => { console.error('reply err:', e?.message || e); return null; });
  if (!isNovel) learn.recordSent(sentMsg, msg.author.id, msg.channel.id, knobs);

  // Log what actually went out (ping + text + images), not the raw model output — skip bots (human-only policy)
  if (!msg.author.bot) {
    const imgs = (options.embeds || []).length ? ` [+${options.embeds.length} image]` : '';
    logChat(guildId, msg.author.id, msg.author.username, userMessage, `${(sent && sent.content) ?? options.content}${imgs}`, { channelId: msg.channel.id, type: interjecting ? 'interject' : 'targeted' }).catch(() => {});
  }

  // Milestone easter egg — fires as a follow-up after the normal reply
  if (!interjecting && !msg.author.bot) {
    const egg = trackAndCheck(msg.author.id, msg.guild?.id ?? null);
    if (egg) {
      setTimeout(() => {
        msg.channel.send({ content: egg, allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
      }, 1500);
    }
  }
}
