import test from 'node:test';
import assert from 'node:assert/strict';
import type { BroadcastState } from '../shared/types';
import { nextStep, readiness, upcomingMatch, type EngineFacts } from '../shared/next-step';
import { captureProgram, ensureProduction } from '../shared/production';
import { AUTOMATION_DEFAULT } from '../shared/automation';
import { applyAction, createSeed } from './state';
import { createFixture } from './test-support/fixture';

const seat = { id: 'me', name: '主机导播', role: 'director' } as never;
const engine: EngineFacts = { mode: 'embedded', available: true, running: true, connected: true, streamActive: false };
const own = (s: BroadcastState) => { Object.assign(ensureProduction(s), { control: { owner: 'me', name: '主机导播' }, automation: { ...AUTOMATION_DEFAULT } }); s.connections.obs.status = 'connected'; return s; };
const step = (s: BroadcastState, over: Partial<Parameters<typeof nextStep>[1]> = {}, now?: number) => nextStep(s, { seat, connected: true, host: true, engine, ...over }, now);

test('a new machine is led from the engine to the match to going live, one step at a time', () => {
  let s = createSeed(); s.production!.control = { owner: 'other', name: '另一席' } as never;
  assert.equal(step(s).id, 'claim'); s = own(s); s.connections.obs.status = 'disconnected';
  assert.equal(step(s, { engine: { ...engine, running: false, connected: false } }).id, 'engine');
  assert.equal(step(s, { engine: { ...engine, available: false, running: false, connected: false } }).id, 'engine-missing');
  assert.equal(step(s, { engine: { ...engine, connected: false } }).tone, 'wait');
  s.connections.obs.status = 'connected'; assert.equal(step(s).id, 'match');
  s = own(applyAction(s, { type: 'quick-match', blueName: '甲队', redName: '乙队', format: 'BO3' }));
  assert.equal(step(s).id, 'take'); s.production!.program = captureProgram(s);
  assert.equal(step(s).id, 'go-live');
  assert.equal(step(s, { engine: { ...engine, streamActive: true } }).id, 'client');
  s.connections.lcu.status = 'connected'; assert.equal(step(s, { engine: { ...engine, streamActive: true } }).id, 'draft');
});
test('people without control and lost connections get no buttons that would fail', () => {
  const s = own(createFixture());
  assert.equal(step(s, { connected: false }).actions.length, 0); assert.equal(step(s, { seat: undefined }).actions.length, 0);
  assert.equal(step(s, { seat: { id: 'x', name: '资料', role: 'data' } as never }).id, 'guest');
});
test('after a game the bar asks only for what the client could not answer', () => {
  const s = own(applyAction(createFixture(), { type: 'finalize-game' }));
  const ask = step(s); assert.equal(ask.id, 'winner'); assert.deepEqual(ask.actions.map(a => a.label), ['苍穹竞技 获胜', '赤焰战队 获胜']);
  const open = own(applyAction(s, { type: 'finalize-game', winner: 'red' })), result = open.gameResults!.find(r => r.id === open.finishedGameId)!;
  if (step(open).id === 'terminal') { assert.equal(step(open).actions.length, 0); assert.equal(step(open, {}, Date.parse(result.endedAt) + 61000).actions[0].do, 'accept-final'); result.terminalSampleAccepted = true; }
  assert.equal(step(open).id, 'next-game'); assert.equal(step(open).tone, 'wait');
  open.production!.automation!.nextGame = false; assert.equal(step(open).tone, 'todo');
  const done = own(applyAction(s, { type: 'finalize-game', winner: 'blue' })); done.gameResults!.forEach(r => { r.terminalSampleAccepted = true; });
  const complete = step(done); assert.equal(complete.id, 'series-complete'); assert.deepEqual(complete.actions[0], { do: 'load-match', matchId: 'm2', label: '载入下一场：半决赛 B' });
});
test('unknown rosters are one question, and known ones never ask', () => {
  const s = own(createFixture()); s.players = s.players.map((p, i) => ({ ...p, id: `live-P${i}#CN1`, registeredPlayerId: undefined }));
  const ask = step(s); assert.equal(ask.id, 'roster'); assert.deepEqual(ask.actions.map(a => a.do), ['adopt', 'adopt']);
  const known = own(applyAction(s, { type: 'adopt-roster', blueTeamId: 'azure' })); assert.notEqual(step(known).id, 'roster');
});
test('the checklist reports facts and the upcoming match skips unreachable rows', () => {
  const s = own(createSeed()), items = Object.fromEntries(readiness(s, engine).map(i => [i.id, i.state]));
  assert.deepEqual(items, { engine: 'done', match: 'todo', client: 'wait', roster: 'wait', audio: 'todo', output: 'todo' });
  assert.equal(upcomingMatch(s), undefined);
  const f = createFixture(); f.schedule[1].tournament = { state: 'waiting' } as never; assert.equal(upcomingMatch(f)?.id, 'm3');
});
