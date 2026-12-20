// Regression set for the nudity models (tests/fixtures/manifest.json). Runs the real models, so it needs
// GREENBOT_NSFW_MODEL and the fetched `url` fixtures in FILTER_FIXTURE_DIR — `nix flake check` provides both.
// Locally without them it skips, unless FILTER_FIXTURES_REQUIRED=1 (CI) makes that a failure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(await readFile(path.join(here, 'fixtures', 'manifest.json'), 'utf8'));
const required = process.env.FILTER_FIXTURES_REQUIRED === '1';
const fixtureDir = process.env.FILTER_FIXTURE_DIR;

const missing = [];
if (!process.env.GREENBOT_NSFW_MODEL) missing.push('GREENBOT_NSFW_MODEL');
if (manifest.items.some(i => i.url) && !fixtureDir) missing.push('FILTER_FIXTURE_DIR');

if (missing.length) {
  test('filter regression set', { skip: !required && `needs ${missing.join(', ')}` }, () => {
    assert.fail(`FILTER_FIXTURES_REQUIRED=1 but ${missing.join(', ')} not set`);
  });
} else {
  const { nsfwScore } = await import('../filter/nsfwModel.js');
  const { nsfwjsScores } = await import('../filter/nsfwjsModel.js');
  const { nudityVerdict } = await import('../filter/verdict.js');

  for (const item of manifest.items) {
    test(`${item.expect}: ${item.name}`, async () => {
      const file = item.file ? path.join(here, 'fixtures', item.file) : path.join(fixtureDir, item.name);
      assert.ok(existsSync(file), `fixture missing: ${file}`);
      const buf = await readFile(file);
      const falconsai = await nsfwScore(buf);
      const { scores } = await nsfwjsScores(buf);
      const v = nudityVerdict(falconsai, scores);
      const info = `falconsai=${falconsai.toFixed(3)} nsfwjs=${JSON.stringify(Object.fromEntries(Object.entries(scores).map(([k, x]) => [k, +x.toFixed(3)])))}`;
      if (item.expect === 'pass') assert.equal(v.block, false, `blocked (${v.reason}) — ${info}`);
      else {
        assert.equal(v.block, true, `NOT blocked — ${info}`);
        if (item.reason) assert.equal(v.reason, item.reason, info);
      }
    });
  }
}
