// The only file the rest of GreenBot imports from learn/. Every function is safe to call: when learn is off, or throws,
// it returns null / does nothing, and the caller keeps its old behaviour. See config.js for the on/off switches.
//
// Knobs he learns per person (base odds = how he behaved before learn existed):
//   case    lower | upper          tone.js case of the reply (sponge-case stays a fixed 3 % outside learn)
//   length  short | normal | long  token budget ×0.7 / ×1 / ×1.4
//   heat    cool | normal | hot    temperature −0.15 / 0 / +0.15
//   hook    none | obsession | topic   what the reply gets tied to; topic = a word this person uses far more than everyone else
//   obsession  which obsession, when hook=obsession

import { enabled, ok, fail } from './config.js';
import { getState } from './store.js';
import { pick } from './bandit.js';
import * as feedback from './feedback.js';
import { observeText, topicFor } from './topics.js';
import { OBSESSIONS } from '../ai/obsessions.js';

const BASE = {
  case: { lower: 0.8, upper: 0.2 },
  length: { short: 0.25, normal: 0.5, long: 0.25 },
  heat: { cool: 0.25, normal: 0.5, hot: 0.25 },
  hook: { none: 0.62, obsession: 0.25, topic: 0.13 },
};
const HOOK_NO_TOPIC = { none: 0.75, obsession: 0.25 };   // same 25 % obsession rate as before learn
const LENGTH_SCALE = { short: 0.7, normal: 1, long: 1.4 };
const HEAT_OFFSET = { cool: -0.15, normal: 0, hot: 0.15 };

const lastObsessionByChannel = new Map();

// → null when learn is off (caller uses its old logic), else
//   { arms, caseMode, budgetScale, tempOffset, hint, tag }
export function chooseKnobs(userId, channelId) {
  if (!enabled()) return null;
  try {
    const k = getState().knobs;
    const g = k.global;
    const u = k.users[userId] ?? {};
    const arms = {};
    for (const knob of ['case', 'length', 'heat']) arms[knob] = pick(BASE[knob], u[knob], g[knob]);

    const topic = topicFor(userId);
    const hookBase = topic ? BASE.hook : HOOK_NO_TOPIC;
    arms.hook = pick(hookBase, u.hook, g.hook);

    let hint = '';
    if (arms.hook === 'obsession') {
      const last = lastObsessionByChannel.get(channelId);
      const base = Object.fromEntries(OBSESSIONS.filter(o => o !== last).map(o => [o, 1]));
      arms.obsession = pick(base, u.obsession, g.obsession);
      lastObsessionByChannel.set(channelId, arms.obsession);
      hint = `[this one: tie it to ${arms.obsession}]`;
    } else if (arms.hook === 'topic') {
      hint = `[they always talk about "${topic}" — tie it to that]`;
    }

    ok();
    return {
      arms,
      caseMode: arms.case,
      budgetScale: LENGTH_SCALE[arms.length],
      tempOffset: HEAT_OFFSET[arms.heat],
      hint,
      tag: `learn ${Object.entries(arms).map(([a, b]) => `${a}=${b}`).join(' ')}${arms.hook === 'topic' ? ` topic=${topic}` : ''}`,
    };
  } catch (e) {
    fail('choose', e);
    return null;
  }
}

// After a reply went out. sentMessage = what msg.reply() resolved to.
export function recordSent(sentMessage, userId, channelId, knobs) {
  if (!knobs || !sentMessage?.id || !enabled()) return;
  try { feedback.track(sentMessage.id, userId, channelId, knobs.arms); ok(); } catch (e) { fail('record', e); }
}

// Every human guild message: word counts + "did they reply to / laugh at him".
export function observeMessage(msg) {
  if (!enabled() || !msg?.guild || msg.author?.bot) return;
  try {
    feedback.onHumanMessage(msg);
    observeText(msg.author.id, msg.content);
    ok();
  } catch (e) { fail('observe', e); }
}

// Every human reaction. Only reactions on his own messages matter.
export function observeReaction(reaction, user) {
  if (!enabled() || user?.bot) return;
  try {
    if (reaction?.message?.author?.id !== reaction?.client?.user?.id) return;
    feedback.onReaction(reaction.message.id, user.id);
    ok();
  } catch (e) { fail('reaction', e); }
}
