// Offline acceptance check. Only aggregate counts and deviations go to stdout.
import assert from 'node:assert/strict';
import { open } from 'node:fs/promises';
import { tsImport } from 'tsx/esm/api';

const { parseReplayDamage } = await tsImport('../server/replay-damage.ts', import.meta.url);
const [file] = process.argv.slice(2);
assert.ok(file && process.argv.length === 3, 'Usage: node scripts/verify-replay-damage.mjs <replay.rofl>');
const handle = await open(file, 'r');
let bytes;
try {
  const info = await handle.stat();
  assert.ok(info.isFile() && info.size <= 128 * 1024 * 1024, 'Invalid or oversized replay');
  bytes = await handle.readFile();
} finally {
  await handle.close();
}

// Production parser checks the build, two independent hero ID sets, total damage and damage taken.
const index = await parseReplayDamage(bytes);
const end = bytes.length - 4;
const footer = JSON.parse(bytes.toString('utf8', end - bytes.readUInt32LE(end), end));
const stats = JSON.parse(footer.statsJson);
const fields = {
  toChampions: 'TOTAL_DAMAGE_DEALT_TO_CHAMPIONS',
  taken: 'TOTAL_DAMAGE_TAKEN',
  physicalToChampions: 'PHYSICAL_DAMAGE_DEALT_TO_CHAMPIONS',
  magicToChampions: 'MAGIC_DAMAGE_DEALT_TO_CHAMPIONS',
  trueToChampions: 'TRUE_DAMAGE_DEALT_TO_CHAMPIONS',
};
const maxDifference = {};
for (const [i, hero] of index.heroes.entries()) {
  const totals = index.at(hero.networkId, index.duration);
  for (const [field, key] of Object.entries(fields)) {
    const raw = stats[i][key];
    assert.ok(raw != null && raw !== '' && Number.isFinite(Number(raw)), `Missing ${key} for slot ${i + 1}`);
    const delta = Math.abs(totals[field] - Number(raw));
    assert.ok(delta < 1.1, `Slot ${i + 1} ${key} differs by ${delta}`);
    maxDifference[field] = Math.max(maxDifference[field] ?? 0, delta);
  }
}
const sides = new Map(index.heroes.map(hero => [hero.networkId, hero.team]));
const enemyHits = index.damageEvents.filter(({source, target}) =>
  sides.has(source) && sides.has(target) && sides.get(source) !== sides.get(target)).length;
console.log(JSON.stringify({
  status: 'passed', build: index.build, duration: index.duration, players: index.heroes.length,
  events: index.damageEvents.length, enemyHits, maxDifference,
}, null, 2));
