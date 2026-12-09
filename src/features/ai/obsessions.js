// Obsession rotation (2026-12-09). The persona says to bring up obsessions "rarely", which a 2B model can't do — it
// fell back on the ones in the persona's example lines: 702 replies since 11-25 had "water table" 51×, rail/tracks
// ~9 %, "signal" 7 %. A concrete "[this one: tie it to X]" on a minority of replies is followed reliably (6/6 tested)
// and makes him more specific; the rest get no hint and stay on what was said.
// Water table / trains / irrigation were left out at first (the persona's examples already over-supply them); x0xt
// put them back the same night — they're his classics, they just rotate with the rest now.

export const OBSESSION_PROB = 0.25;

export const OBSESSIONS = [
  'firearms', 'antiques', 'the water table', 'trains', 'irrigation', 'ham radio', 'fluoride', 'the post office', 'fallout shelters',
  'county zoning boards', 'birds not being real', 'the census', 'grain silos', 'the electric company',
  'satellite TV', 'the DMV', 'daylight saving time', 'pennies', 'lighthouses', 'the weather service',
  'public libraries', 'cell towers', 'canned food', 'fireworks', 'the phone book', 'mattress stores',
];

const lastByChannel = new Map();

// Returns an obsession for this reply, or null (most replies). Never repeats the channel's previous pick.
export function pickObsession(channelId, rand = Math.random) {
  if (rand() >= OBSESSION_PROB) return null;
  const last = lastByChannel.get(channelId);
  const pool = OBSESSIONS.filter(o => o !== last);
  const pick = pool[Math.floor(rand() * pool.length)];
  lastByChannel.set(channelId, pick);
  return pick;
}
