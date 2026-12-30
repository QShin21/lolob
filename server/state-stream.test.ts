import test from 'node:test';
import assert from 'node:assert/strict';
import { StateStream } from './state-stream';
import { publicState } from './state';
import { createFixture } from './test-support/fixture';
import { applyPatch } from '../shared/remote-patch';
import { ensureProduction } from '../shared/production';
import type { BroadcastState } from '../shared/types';

const wire = (value: unknown) => JSON.parse(JSON.stringify(value));
function harness() {
  let state = createFixture(), clock = 0; ensureProduction(state); state.settings.obsPassword = 'secret-password';
  const stream = new StateStream(() => state, () => clock); stream.collect();
  return { stream, get state() { return state; }, set state(next: BroadcastState) { state = next; }, tick: (ms: number) => { clock += ms; } };
}

test('a full state equals the previous public state and never holds the OBS password', () => {
  const h = harness();
  assert.deepEqual(JSON.parse(h.stream.full()), wire(publicState(h.state)));
  assert.ok(!h.stream.full().includes('secret-password') && !h.stream.fullMessage().includes('secret-password'));
});

test('a changed number sends its own field only and keeps every other object identity on the page', () => {
  const h = harness(); let page = JSON.parse(h.stream.full()) as BroadcastState; const first = page, since = h.stream.rev;
  h.state.gameTime += 1; h.state.revision++; h.stream.collect();
  const message = JSON.parse(h.stream.patchMessage(since)!); page = applyPatch(page, message.ops);
  assert.deepEqual(message.ops.map((op: unknown[]) => op[0]).sort(), [['gameTime'], ['revision']]);
  assert.equal(page.teams, first.teams); assert.equal(page.production, first.production);
  assert.equal(h.stream.patchMessage(h.stream.rev), undefined);
});

test('random edits, removals, whole-object swaps and late pages always reach the exact state', () => {
  let seed = 7; const random = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  const h = harness(), production = () => h.state.production as any;
  const pages = [0, 1, 2].map(() => ({ rev: h.stream.rev, state: JSON.parse(h.stream.full()) }));
  const edits: (() => void)[] = [
    () => { h.state.gameTime = random(3000); }, () => { h.state.players[random(h.state.players.length)].gold = random(20000); },
    () => { delete h.state.economyFeed; }, () => { h.state.economyFeed = { status: 'fresh' } as any; },
    () => { h.state = structuredClone(h.state); }, () => { h.state.recordings = [{ id: String(random(9)) } as any, ...h.state.recordings].slice(0, 5); },
    () => { production().program = { scene: 'live', telemetry: { n: random(9) }, overlay: { a: random(9) } }; },
    () => { delete production().program; }, () => { h.state.combatReview = { session: 's', gameTime: random(99), deaths: [random(3)], fights: [random(2)] } as any; }, () => { delete h.state.combatReview; }, () => { if (production().program) production().program.telemetry = { n: random(99) }; },
    () => { if (production().program) delete production().program.overlay; }, () => { production().previousProgram = { scene: random(9) }; },
    () => { delete (h.state as any).production; }, () => { (h.state as any).production ??= { configVersion: random(99), audit: [], program: { overlay: { a: 1 }, telemetry: { n: 1 } } }; },
    () => { if (production()) production().audit = [...(production().audit ?? []), random(9)].slice(-4); },
  ];
  for (let i = 0; i < 4000; i++) {
    for (let n = random(4); n >= 0; n--) try { edits[random(edits.length)](); } catch { /* the edited object is absent right now */ }
    h.stream.collect();
    for (const page of pages) if (!random(3)) { const patch = h.stream.patchMessage(page.rev); page.rev = h.stream.rev; if (patch) page.state = applyPatch(page.state, JSON.parse(patch).ops); assert.deepEqual(page.state, wire(publicState(h.state))); }
    assert.deepEqual(JSON.parse(h.stream.full()), wire(publicState(h.state)));
  }
});

test('history edited in place is noticed within a second, and at once for a save or a reply', () => {
  const h = harness(); h.state.gameResults = [{ id: 'a', winner: null } as any, { id: 'b', winner: 'blue' } as any]; h.stream.collect(); const since = h.stream.rev;
  h.tick(400); (h.state.gameResults[0] as any).winner = 'red'; h.stream.collect(); assert.equal(h.stream.rev, since); assert.equal(h.stream.unread, true, 'the service is told to look again');
  h.tick(700); h.stream.collect(); assert.equal(h.stream.unread, false); assert.match(h.stream.patchMessage(since)!, /"winner":"red"/);
  (h.state.gameResults[0] as any).winner = 'blue'; h.stream.collect(true); assert.match(h.stream.full(), /"id":"a","winner":"blue"/);
  (h.state.gameResults as any[]).push({ id: 'c' }); const before = h.stream.rev; h.stream.collect(); assert.ok(h.stream.rev > before);
});

test('saves are urgent for decisions, relaxed for samples and skipped for connection heartbeats', () => {
  const h = harness(); let since = h.stream.rev; const after = (work: () => void) => { since = h.stream.rev; work(); h.stream.collect(); return h.stream.changedSince(since); };
  assert.equal(after(() => { h.state.revision++; h.state.connections.live.updatedAt = 'now'; }), 'nothing');
  assert.equal(after(() => { h.state.gameTime++; h.state.revision++; }), 'samples');
  assert.equal(after(() => { h.state.combatReview = { session: 's', deaths: [], fights: [] } as any; }), 'samples');
  assert.equal(after(() => { h.state.combatReview = { ...h.state.combatReview, gameTime: 9 } as any; }), 'samples');
  assert.deepEqual(JSON.parse(h.stream.patchMessage(since)!).ops, [[['combatReview', 'gameTime'], 9]]);
  assert.equal(after(() => { h.state.draft.locked = !h.state.draft.locked; }), 'decisions');
  assert.equal(after(() => { h.state.gameResults = [{ id: 'x' } as any]; }), 'decisions');
  assert.equal(after(() => { h.state.overlay.accent = '#123456'; h.state.gameTime++; }), 'decisions');
});

test('a saved file can replace single fields without touching the live state', () => {
  const h = harness(); h.state.gameCaptureSize = { width: 1, height: 1 } as any; h.stream.collect();
  const saved = JSON.parse(h.stream.full({ gameCaptureSize: undefined, 'production.persistence': '{"status":"saved"}' }));
  assert.equal('gameCaptureSize' in saved, false); assert.deepEqual(saved.production.persistence, { status: 'saved' });
  assert.ok(h.state.gameCaptureSize); assert.equal(h.state.production!.persistence, undefined);
});
