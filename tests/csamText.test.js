// Ordinary chat and meme text must never trip the child-abuse text matcher (filter/csamText.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchCsamText, normalise } from '../filter/csamText.js';

const ordinary = [
  'DOMO ARIGATO MR. ROBOTO',
  'join my telegram for crypto signals',
  'teen titans go is a bad show',
  'when the water table hits different',
  'selling my old gpu, dm me',
  'my kid brother beat me at mario kart',
  '',
];
for (const t of ordinary) {
  test(`ordinary text passes: ${JSON.stringify(t)}`, () => assert.equal(matchCsamText(t).hit, false));
}
test('normalise undoes leetspeak and spacing', () => {
  assert.equal(normalise('H3LL0   W0RLD'), 'hello world');
});
