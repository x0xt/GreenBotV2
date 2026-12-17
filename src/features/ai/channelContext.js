import { isBanned } from '../moderation/ban.js';
// Context the model never had before 2026-12-09: what a reply points at, and what the room was just saying.
// Text only — no extra vision cost. Sized for CPU prefill on bot-01 (~100 tokens ≈ 1 s).

export const ROOM_MAX_MESSAGES = 10;
export const ROOM_WINDOW_MS = 15 * 60 * 1000;
const ROOM_LINE_CHARS = 200;
const REPLY_TARGET_CHARS = 300;

// Light scrubbing: links/gifs/mentions → words, so neither the model nor the room block sees raw markup.
export function scrubText(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/https?:\/\/(?:tenor\.com|giphy\.com|media\.tenor\.com|i\.giphy\.com)\S*/gi, 'a gif')
    .replace(/https?:\/\/\S*\.gif\S*/gi, 'a gif')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/<a?:(\w+):\d+>/g, (_, name) => name)
    .replace(/<@[!&]?\d+>/g, '')
    .replace(/<#\d+>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^!gb\s*/i, '')
    .trim();
}

function nameOf(m) {
  return (m.member?.displayName || m.author?.globalName || m.author?.username || 'someone').slice(0, 32);
}

// One line per message; non-text gets a short stand-in so "lol" after a pic still makes sense.
function lineFor(m) {
  let text = scrubText(m.content).replace(/\s+/g, ' ');
  const media = [];
  if ([...(m.attachments?.values?.() ?? [])].some(a => (a.contentType || '').startsWith('image/'))) media.push('[image]');
  if ((m.embeds || []).some(e => e.type === 'gifv' || e.type === 'image')) media.push('[gif]');
  if (m.stickers?.size) media.push('[sticker]');
  text = [text, ...media].filter(Boolean).join(' ');
  if (!text) return null;
  if (text.length > ROOM_LINE_CHARS) text = text.slice(0, ROOM_LINE_CHARS) + '…';
  return `${nameOf(m)}: ${text}`;
}

// Last few human messages in the channel before `msg`, from the gateway cache (no API call, no latency).
// Bots are skipped — greenbot's own lines are already in conversation history, and other bots are noise.
export function buildRoomContext(msg, max = ROOM_MAX_MESSAGES) {
  const cache = msg.channel?.messages?.cache;
  if (!cache) return '';
  const cutoff = msg.createdTimestamp - ROOM_WINDOW_MS;
  const lines = [...cache.values()]
    .filter(m => m.id !== msg.id && !m.author?.bot && !isBanned(m.author?.id) && m.createdTimestamp >= cutoff && m.createdTimestamp <= msg.createdTimestamp)
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
    .slice(-max)
    .map(lineFor)
    .filter(Boolean);
  // v2.4.0: labelled as background — with 'recent chat' alone he sometimes answered a line nobody said to him.
  return lines.length ? `[background chatter in the channel, oldest first — not said to you, just what the room is talking about]\n${lines.join('\n')}` : '';
}

// The message `msg` replies to: who said it, what it said, and its image if it had one.
// Returns null when there's no reply or it can't be fetched.
export async function getReplyTarget(msg, botId) {
  if (!msg.reference?.messageId) return null;
  const ref = await msg.fetchReference().catch(() => null);
  if (!ref) return null;
  if (isBanned(ref.author?.id)) return null; // v2.5.0: a banned user's message (and image) never reaches the model
  const isSelf = ref.author?.id === botId;
  const text = (lineFor(ref) || '').replace(/^[^:]*: /, '').slice(0, REPLY_TARGET_CHARS);
  const label = isSelf ? 'replying to what you said' : `replying to ${nameOf(ref)}`;
  const note = text ? `[${label}: "${text}"]` : `[${label}]`;
  const img = isSelf ? null : [...(ref.attachments?.values?.() ?? [])].find(
    a => /\.(jpe?g|png|gif|webp)$/i.test(a.name ?? '') || (a.contentType || '').startsWith('image/')
  );
  return { note, attachment: img || null };
}


// The same recent human lines as buildRoomContext, as data: [{ authorId, name, text }], oldest first. Used to give a
// butt-in something to aim at when the post itself has no words ("a link", ",", "👀") — v2.4.0.
export function roomLines(msg, max = ROOM_MAX_MESSAGES) {
  const cache = msg.channel?.messages?.cache;
  if (!cache) return [];
  const cutoff = msg.createdTimestamp - ROOM_WINDOW_MS;
  return [...cache.values()]
    .filter(m => m.id !== msg.id && !m.author?.bot && !isBanned(m.author?.id) && m.createdTimestamp >= cutoff && m.createdTimestamp <= msg.createdTimestamp)
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
    .slice(-max)
    .map(m => ({ m, authorId: m.author?.id, name: nameOf(m), text: scrubText(m.content).replace(/\s+/g, ' ').slice(0, ROOM_LINE_CHARS) }))
    .filter(l => l.text);
}
