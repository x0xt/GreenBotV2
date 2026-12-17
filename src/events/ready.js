import { Events } from 'discord.js';
import { ensureDir } from '../features/user/userMemory.js';
import { IMAGE_POOL_ROOT, OLLAMA_HOST, MODEL } from '../shared/constants.js';
import { fetchWithTimeout } from '../shared/network.js';
import { setClient } from '../../filter/filterClient.js';
import { startPoolSweep } from '../features/media/imagePool.js';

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

  startPoolSweep(); // v2.5.0: re-check every pool file against the current filter before it can be posted

  console.log(`Logged in as ${client.user.tag} (MODEL=${MODEL}, HOST=${OLLAMA_HOST})`);
}
