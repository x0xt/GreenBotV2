// src/features/moderation/ban.js — v2.5.0
// /greenban and the auto-ban for CSAM sale ads. A banned user is ignored completely: no replies, no image
// collection, no commands, no reactions, and their messages are left out of the room context the model sees.

import { readdir, readFile, unlink } from 'fs/promises';
import { createHash } from 'crypto';
import path from 'path';
import { IMAGE_POOL_ROOT, isAdmin } from '../../shared/constants.js';
import { banUser, isBanned, hashesFromUser, addToBlocklist } from '../../../filter/filterDb.js';
import { getClient } from '../../../filter/filterClient.js';

export { isBanned };

// Admins, the owner and the bot itself can't be banned — a typo shouldn't be able to lock x0xt out.
export function canBeBanned(userId, botId = getClient()?.user?.id) {
  return !!userId && !isAdmin(userId) && String(userId) !== String(botId);
}

// Delete every pool file whose hash this user contributed (only known for images saved since v2.5.0)
// and blocklist those hashes so the same image can't come back in from someone else.
export async function purgeUserFromPool(userId) {
  const hashes = new Set(hashesFromUser(userId));
  if (!hashes.size) return 0;
  let removed = 0;
  let files = [];
  try { files = await readdir(IMAGE_POOL_ROOT); } catch { return 0; }
  for (const f of files) {
    const fp = path.join(IMAGE_POOL_ROOT, f);
    try {
      const md5 = createHash('md5').update(await readFile(fp)).digest('hex');
      if (hashes.has(md5)) {
        await unlink(fp);
        removed++;
      }
    } catch { /* gone already */ }
  }
  for (const h of hashes) addToBlocklist(h, `greenban:${userId}`);
  return removed;
}

// Ban + purge. Returns { banned, purged } — banned=false if the user is protected.
export async function greenban(userId, { by = null, reason = null } = {}) {
  if (!canBeBanned(userId)) return { banned: false, purged: 0 };
  banUser(userId, by, reason);
  const purged = await purgeUserFromPool(userId).catch(() => 0);
  console.log(`[greenban] ${userId} banned by ${by ?? 'auto'} (${reason ?? 'no reason'}), ${purged} pool file(s) purged`);
  return { banned: true, purged };
}

// Auto-response to a CSAM sale ad (in message text or in an image): ban the poster, try to delete the
// message, return a one-line summary of what was done for the report.
export async function autoBanForSaleAd(msg, why) {
  const done = [];
  const uid = msg?.author?.id;
  if (uid) {
    const r = await greenban(uid, { by: 'auto', reason: `CSAM sale ad: ${why}` });
    done.push(r.banned ? `greenbanned${r.purged ? `, ${r.purged} pool file(s) purged` : ''}` : 'NOT banned (admin/protected)');
  }
  if (msg?.deletable) {
    const ok = await msg.delete().then(() => true).catch(() => false);
    done.push(ok ? 'message deleted' : 'message delete FAILED — delete it by hand');
  } else {
    done.push('bot lacks Manage Messages here — delete the message by hand');
  }
  return done.join('; ');
}
