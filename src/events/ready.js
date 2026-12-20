import { Events } from 'discord.js';
import { ensureDir } from '../features/user/userMemory.js';
import { IMAGE_POOL_ROOT, OLLAMA_HOST, MODEL } from '../shared/constants.js';
import { fetchWithTimeout } from '../shared/network.js';
import { setClient } from '../../filter/filterClient.js';
import { startPoolSweep, prunePool } from '../features/media/imagePool.js';
import { startFilterQueue } from '../../filter/queue.js';
import { runSaveFilter, sendReport } from '../../filter/contentFilter.js';
import { autoBanForSaleAd } from '../features/moderation/ban.js';

let botStartTime = Date.now();
export function getBotStartTime() { return botStartTime; }

export const name = Events.ClientReady;
export const once = true;

export async function execute(client) {
  botStartTime = Date.now();
  setClient(client);
  await ensureDir(IMAGE_POOL_ROOT);

  try {
    const r = await fetchWithTimeout(`${OLLAMA_HOST}/api/tags`, {}, 5000);
    console.log(`Ollama health: ${r.ok ? 'OK' : `FAIL (${r.status})`}`);
  } catch (e) {
    console.warn('Ollama not reachable at startup:', e?.message || e);
  }

  // v2.7.0: every collected image is checked from the queue before it reaches the pool
  await startFilterQueue({
    runSaveFilter,
    onPassed: () => prunePool(),
    onSaleAd: (row, v) => handleQueuedSaleAd(client, row, v),
  });
  startPoolSweep(); // v2.5.0: re-check every pool file against the current filter before it can be posted

  console.log(`Logged in as ${client.user.tag} (MODEL=${MODEL}, HOST=${OLLAMA_HOST})`);
}

// A CSAM sale ad found by the queue: the original message object is gone by now, so fetch it again to ban the
// poster and delete it. If it can't be fetched (deleted, no access), still ban by user id.
async function handleQueuedSaleAd(client, row, v) {
  let msg = null;
  try {
    if (row.channel_id && row.message_id) {
      const ch = await client.channels.fetch(row.channel_id);
      msg = await ch?.messages?.fetch(row.message_id);
    }
  } catch { /* gone or no access */ }
  if (!msg && row.source_user_id) msg = { author: { id: row.source_user_id }, deletable: false };
  if (!msg) return;
  const actions = await autoBanForSaleAd(msg, 'image');
  await sendReport({
    filepath: row.filepath, hashMd5: v.hashMd5, reason: 'CSAM sale ad in image — poster auto-banned', sourceUrl: row.source_url,
    sourceUserId: row.source_user_id, messageUrl: row.message_url, channelId: row.channel_id, postedAt: row.posted_at, actions,
  });
}
