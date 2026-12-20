import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickFrames } from '../filter/frames.js';

test('still image: one frame', () => assert.deepEqual(pickFrames(1, 8), [0]));
test('short GIF: every frame', () => assert.deepEqual(pickFrames(5, 8), [0, 1, 2, 3, 4]));
test('long GIF: 8 frames, first and last included, evenly spread', () => {
  const f = pickFrames(96, 8);
  assert.equal(f.length, 8);
  assert.equal(f[0], 0);
  assert.equal(f.at(-1), 95);
  for (let i = 1; i < f.length; i++) assert.ok(f[i] > f[i - 1]);
});
test('bad page counts fall back to one frame', () => {
  assert.deepEqual(pickFrames(0, 8), [0]);
  assert.deepEqual(pickFrames(NaN, 8), [0]);
});
