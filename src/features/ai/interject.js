// Butt-ins that roast what was said instead of saying something random (v2.4.0).
//
// v2.3.1 log review: of the interjects since 12-09 about 2/3 had nothing to do with the post. Two causes: the post often
// has no words at all ("a link" with no preview, ",", "v", "👀") so there is nothing to react to, and the joke shapes /
// obsession hint then pulled in a random agency or obsession. Here we pick a TARGET first — the post if it has
// something in it, else the most recent meaty thing that person (or the room) said — and the prompt says roast that.
// Nothing to aim at and no topic → don't butt in at all.
import { contentWords } from './candidates.js';
import { roomLines } from './channelContext.js';

const meaty = (text, min) => contentWords(text).length >= min;

// → { aim: 'post'|'theirs'|'room'|'topic', target, targetName, aimText, replyTo?, authorId? } or null (skip the butt-in).
// aim 'room' = someone else said the meaty thing: the reply goes to THEIR message (replyTo), so the roast lands on them.
export function pickTarget(msg, { postText, speaker, hasImage, embedText, topicHint }) {
  if (hasImage || embedText || meaty(postText, 1)) return { aim: 'post', target: postText, targetName: speaker, aimText: `${postText} ${embedText || ''}`.trim() };
  const lines = roomLines(msg);
  const mine = [...lines].reverse().find(l => l.authorId === msg.author.id && meaty(l.text, 3));
  if (mine) return { aim: 'theirs', target: mine.text, targetName: speaker, aimText: mine.text };
  const any = [...lines].reverse().find(l => meaty(l.text, 4));
  if (any) return { aim: 'room', target: any.text, targetName: any.name, aimText: any.text, replyTo: any.m, authorId: any.authorId };
  if (topicHint) return { aim: 'topic', target: postText, targetName: speaker, aimText: '' };
  return null;
}

// The single user turn a butt-in sends. Same stateless shape as before: room block, reply target, the post, hint.
export function interjectPrompt({ aim, target, targetName }, { room, replyNote, userMessage, hint }) {
  const head = {
    post: `[you're lurking. ${targetName} just posted this. butt in with one line that roasts ${targetName} for exactly this post: grab one specific detail of it and twist it. it has to be obviously about this post, not a random fact.]`,
    theirs: `[you're lurking. ${targetName} just posted something with no words, but earlier they said: "${target}". butt in with one line that roasts ${targetName} for THAT: grab one specific detail and twist it. it has to be obviously about what they said.]`,
    room: `[you're lurking. ${targetName} just said: "${target}". butt in with one line that roasts ${targetName} for exactly that: grab one specific detail and twist it. it has to be obviously about what they said.]`,
    topic: `[you're lurking. ${targetName} just posted something with no words. butt in with one line that roasts ${targetName} personally.]`,
  }[aim];
  return [head, room, replyNote, aim === 'post' ? `${room ? '[the post:] ' : ''}"${userMessage}"` : '', hint].filter(Boolean).join('\n');
}
