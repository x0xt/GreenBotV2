// Did a reply land? A reply counts as a hit if, within SETTLE_MS, any human reacted to it or replied to it, or the
// person he answered laughed in the channel within LAUGH_WINDOW_MS. Otherwise a miss. Scored once, then forgotten.
// A reply that only tells him off ("stfu", "nobody asked") makes it a miss for good, whatever else happens (v2.4.0).
import { getState, markDirty } from './store.js';
import { record } from './bandit.js';
import { SETTLE_MS, LAUGH_WINDOW_MS, LAUGH_RE, DISMISS_RE } from './config.js';

const pending = new Map(); // botMessageId -> { userId, channelId, arms, sentAt, hit, why }

export function track(botMessageId, userId, channelId, arms) {
  pending.set(botMessageId, { userId, channelId, arms, sentAt: Date.now(), hit: false, why: '' });
}

export function onReaction(botMessageId, reactorId) {
  const p = pending.get(botMessageId);
  if (p && !p.hit && !p.told) { p.hit = true; p.why = reactorId === p.userId ? 'react' : 'react-other'; }
}

export function onHumanMessage(msg) {
  const refId = msg.reference?.messageId;
  if (refId && pending.has(refId)) {
    const p = pending.get(refId);
    if (DISMISS_RE.test((msg.content || '').trim())) { p.hit = false; p.told = true; p.why = 'told-off'; }
    else if (!p.hit && !p.told) { p.hit = true; p.why = 'replied'; }
  }
  if (!LAUGH_RE.test(msg.content || '')) return;
  const now = Date.now();
  for (const p of pending.values()) {
    if (!p.hit && !p.told && p.channelId === msg.channel.id && p.userId === msg.author.id && now - p.sentAt <= LAUGH_WINDOW_MS) {
      p.hit = true; p.why = 'laughed';
    }
  }
}

function settle(p) {
  const k = getState().knobs;
  const u = (k.users[p.userId] ??= {});
  for (const [knob, arm] of Object.entries(p.arms)) {
    record((k.global[knob] ??= {}), arm, p.hit);
    record((u[knob] ??= {}), arm, p.hit);
  }
  markDirty();
  console.log(`LEARN: ${p.hit ? 'hit' : 'miss'}${p.why ? ` (${p.why})` : ''} ${Object.entries(p.arms).map(([a, b]) => `${a}=${b}`).join(' ')}`);
}

setInterval(() => {
  const now = Date.now();
  for (const [id, p] of pending) {
    if (now - p.sentAt >= SETTLE_MS) {
      pending.delete(id);
      try { settle(p); } catch (e) { console.error('LEARN ERR (settle):', e?.message || e); }
    }
  }
}, 30_000).unref();

export function pendingCount() { return pending.size; }
