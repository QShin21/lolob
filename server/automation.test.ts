import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import type { BroadcastState } from '../shared/types';
import { AUTOMATION_DEFAULT, AutoDirector, automation, directorTarget } from '../shared/automation';
import { splitStreamAddress } from '../shared/stream-address';
import { teamTag } from '../shared/quick-match';
import { currentGameResult } from '../shared/game-results';
import { captureProgram, checkFingerprint, ensureProduction, productionKey, programState } from '../shared/production';
import { applyAction, createSeed, normalizeSavedState } from './state';
import { autoAdvanceGame } from './auto-next-game';
import { acceptNextGameSample } from './game-results';
import { AutoChecks, AUTO_CHECK_ACTOR } from './auto-checks';
import { ControlSeats } from './control-seats';
import { enableReplayApi, replayEnabled, withReplayEnabled } from './replay';
import { createFixture } from './test-support/fixture';

const fixture = (director: 'off' | 'prepare' | 'take' = 'take'): BroadcastState => {
  const s = createFixture();
  Object.assign(ensureProduction(s), { automation: { ...AUTOMATION_DEFAULT, director }, entry: 'live' });
  s.connections.live.updatedAt = new Date().toISOString();
  s.previewScene = 'draft'; s.programScene = 'draft'; s.production!.program = captureProgram(s); s.production!.sidesFor = productionKey(s);
  return s;
};
const fresh = (s: BroadcastState, now: number) => { s.connections.live.updatedAt = new Date(now).toISOString(); return s; };
/** The first look after a start only learns the running stage, so tests begin from an empty one. */
const director = (s: BroadcastState, now: number) => { const d = new AutoDirector(), idle = structuredClone(s); idle.phase = 'pregame'; ensureProduction(idle).entry = 'waiting'; idle.connections.lcu.status = 'connected'; d.observe(idle, now); return d; };

test('automation is off for states that never chose it, and settings are validated and owner-only', () => {
  assert.deepEqual(automation(createSeed()), { director: 'off', nextGame: false, checks: false });
  const s = createFixture(), next = applyAction(s, { type: 'production', command: { op: 'settings', automation: { director: 'take' } } });
  assert.deepEqual(automation(normalizeSavedState(JSON.parse(JSON.stringify(next)))), { director: 'take', nextGame: false, checks: false });
  for (const automation of [{ director: 'always' }, { nextGame: 1 }, { checks: 'yes' }, 'take']) assert.throws(() => applyAction(s, { type: 'production', command: { op: 'settings', automation } }));
  const seats = new ControlSeats(), owner = seats.issue({ role: 'director' }, true), other = seats.issue({ role: 'director' }, true), data = seats.issue({ role: 'data' }, true);
  assert.doesNotThrow(() => seats.authorize(owner.token, 'production', { op: 'settings', automation: { director: 'take' } }));
  for (const { token } of [other, data]) {
    assert.throws(() => seats.authorize(token, 'production', { op: 'settings', automation: { director: 'take' } }));
    assert.throws(() => seats.authorize(token, 'quick-match')); assert.throws(() => seats.authorize(token, 'adopt-roster'));
  }
});
test('the director follows evidence only and stays still when the feed is old, paused or being replayed', () => {
  const s = fixture(), now = Date.now();
  assert.equal(directorTarget(s, now)?.scene, 'live');
  assert.equal(directorTarget(s, now + 20000), null);
  s.phase = 'draft'; assert.equal(directorTarget(s, now)?.scene, 'draft');
  s.phase = 'live'; s.production!.entry = 'loading'; assert.equal(directorTarget(s, now), null); s.gameTime = 0; assert.equal(directorTarget(s, now)?.scene, 'lineup');
  s.players[3].championId = ''; assert.equal(directorTarget(s, now), null);
  s.phase = 'pregame'; s.production!.entry = 'bp'; assert.equal(directorTarget(s, now), null);
});
test('prepare moves the preview once per stage and never the programme', () => {
  const s = fixture('prepare'), now = Date.now(), d = director(s, now);
  assert.deepEqual({ ...d.observe(fresh(s, now), now), key: undefined }, { key: undefined, scene: 'live', label: '比赛开始', action: 'prepare' });
  for (let i = 1; i < 30; i++) assert.equal(d.observe(fresh(s, now + i * 1000), now + i * 1000), null);
});
test('take waits for the stage to settle and respects a person who chose another picture', () => {
  const run = (change?: (s: BroadcastState) => void) => {
    const s = fixture(), now = Date.now(), d = director(s, now), actions: string[] = [];
    for (let i = 0; i < 12; i++) {
      const step = d.observe(fresh(s, now + i * 1000), now + i * 1000);
      if (step?.action === 'prepare') s.previewScene = step.scene;
      if (step) actions.push(`${i}:${step.action}`);
      if (i === 1) change?.(s);
    }
    return actions;
  };
  assert.deepEqual(run(), ['0:prepare', '3:take']);
  assert.deepEqual(run(s => { s.previewScene = 'economy'; }), ['0:prepare']);
  assert.deepEqual(run(s => { s.programScene = 'schedule'; }), ['0:prepare']);
  assert.deepEqual(run(s => { s.production!.playingClipId = 'clip'; }), ['0:prepare']);
});
test('after a restart in the middle of a game the programme is left to a person', () => {
  const s = fixture(), now = Date.now(), d = new AutoDirector();
  const first = d.observe(s, now); assert.equal(first?.action, 'prepare'); s.previewScene = 'live';
  for (let i = 1; i < 12; i++) assert.equal(d.observe(fresh(s, now + i * 1000), now + i * 1000), null);
});

test('a picture chosen by a person is never replaced under their hand', () => {
  const s = fixture(), now = Date.now(), d = director(s, now);
  assert.equal(d.observe(s, now)?.action, 'prepare'); s.previewScene = 'live';
  d.touched(now + 500); for (let i = 1; i < 12; i++) assert.equal(d.observe(fresh(s, now + i * 1000), now + i * 1000), null);
  const early = director(s, now); early.touched(now);
  assert.equal(early.observe(s, now + 1000), null); assert.equal(early.observe(fresh(s, now + 6000), now + 6000), null);
  s.previewScene = 'economy'; const waiting = director(s, now); waiting.touched(now);
  assert.equal(waiting.observe(fresh(s, now + 1000), now + 1000), null); assert.equal(waiting.observe(fresh(s, now + 6000), now + 6000)?.action, 'prepare');
  const restarted = new AutoDirector(); restarted.touched(now); for (let i = 0; i < 12; i++) assert.equal(restarted.observe(fresh(s, now + i * 1000), now + i * 1000), null);
});

const finished = (winner?: 'blue' | 'red') => {
  const s = applyAction(createFixture(), { type: 'finalize-game', ...(winner ? { winner } : {}) });
  ensureProduction(s).automation = { ...AUTOMATION_DEFAULT }; ensureProduction(s).draftMode = 'auto';
  return s;
};
test('the next champion select advances a decided game, and an undecided one always waits', () => {
  // The fixture is game two of a series the blue side already leads, so a red win leaves it open.
  const s = finished('red'), later = Date.now() + 60000, game = s.match.game, before = structuredClone(programState(s).match);
  assert.equal(currentGameResult(s)?.seriesComplete, false);
  const draft = { ...structuredClone(s.draft), bluePicks: [], redPicks: [], locked: false }, locked = { ...draft, locked: true };
  assert.equal(autoAdvanceGame(s, { phase: 'EndOfGame', draft }, later), false);
  assert.equal(autoAdvanceGame(s, { phase: 'ChampSelect', gameId: '99', draft }, Date.now()), false);
  assert.equal(autoAdvanceGame(s, { phase: 'ChampSelect', gameId: '99' }, later), false, 'a phase without a readable selection is no evidence');
  assert.equal(autoAdvanceGame(s, { phase: 'ChampSelect', draft: locked }, later), false, 'a finished selection without an id may be the old one');
  const same = structuredClone(s); currentGameResult(same)!.sourceGameId = '98'; assert.equal(autoAdvanceGame(same, { phase: 'ChampSelect', gameId: '98', draft }, later), false);
  assert.equal(autoAdvanceGame(structuredClone(s), { phase: 'ChampSelect', draft }, later), true);
  assert.equal(autoAdvanceGame(s, { phase: 'ChampSelect', gameId: '99', draft }, later), true);
  assert.equal(s.match.game, game + 1); assert.ok(s.awaitingNextGame); assert.equal(s.phase, 'pregame');
  assert.deepEqual(programState(s).match, before);
  const undecided = finished(); assert.equal(autoAdvanceGame(undecided, { phase: 'ChampSelect', gameId: '99', draft }, later), false);
  const complete = finished('blue'); assert.equal(currentGameResult(complete)?.seriesComplete, true); assert.equal(autoAdvanceGame(complete, { phase: 'ChampSelect', gameId: '99', draft }, later), false);
  const disabled = finished('red'); disabled.production!.automation!.nextGame = false; assert.equal(autoAdvanceGame(disabled, { phase: 'ChampSelect', gameId: '99', draft }, later), false);
});

test('quick match builds everything from two names, keeps known teams and drops the unused stand-ins', () => {
  const seed = createSeed(), next = applyAction(seed, { type: 'quick-match', blueName: ' 苍穹 竞技 ', redName: 'Red Star Gaming', format: 'BO5' });
  assert.deepEqual(next.teams.map(t => [t.name, t.tag]), [['苍穹 竞技', '苍穹竞技'], ['Red Star Gaming', 'RSG']]);
  assert.equal(next.match.blueTeamId, next.teams[0].id); assert.equal(next.match.format, 'BO5'); assert.equal(next.match.game, 1);
  assert.equal(next.schedule.length, 1); assert.equal(next.revision, seed.revision + 1); assert.ok(next.production!.configVersion > seed.production!.configVersion);
  const again = applyAction(next, { type: 'quick-match', blueName: 'red star gaming', redName: '新队', format: 'BO1' });
  assert.equal(again.teams.length, 3); assert.equal(again.match.blueTeamId, next.teams[1].id);
  for (const bad of [{ blueName: '', redName: 'A', format: 'BO1' }, { blueName: 'A', redName: 'a', format: 'BO1' }, { blueName: 'A', redName: 'B', format: 'BO2' }]) assert.throws(() => applyAction(seed, { type: 'quick-match', ...bad }));
  assert.equal(seed.schedule.length, 0); assert.equal(teamTag('T1'), 'T1');
});
test('quick match after a finished game does not reuse that game and keeps the programme on air', () => {
  const s = finished('blue'), on = structuredClone(programState(s).match);
  const next = applyAction(s, { type: 'quick-match', blueName: '甲队', redName: '乙队', format: 'BO3' });
  assert.ok(next.awaitingNextGame?.rosterFingerprint); assert.deepEqual(programState(next).match, on); assert.equal(currentGameResult(next), undefined);
});

const observed = () => {
  const s = createFixture();
  for (const id of ['azure', 'ember']) s.teams.find(t => t.id === id)!.players = [];
  s.players = s.players.map((p, i) => ({ ...p, id: `live-Player ${i}#CN1`, name: `Player ${i}` }));
  return s;
};
test('one answer registers ten accounts, settles the sides and recognises them next time', () => {
  const s = observed(), next = applyAction(s, { type: 'adopt-roster', blueTeamId: 'ember' });
  assert.equal(next.match.blueTeamId, 'ember'); assert.equal(next.match.redScore, s.match.blueScore);
  assert.deepEqual(next.teams.find(t => t.id === 'ember')!.players.map(p => p.account), [0, 1, 2, 3, 4].map(i => `Player ${i}#CN1`));
  assert.ok(next.players.every(p => p.registeredPlayerId)); assert.equal(next.production!.autoSides, true);
  assert.equal(applyAction(next, { type: 'adopt-roster', blueTeamId: 'ember' }).teams.find(t => t.id === 'ember')!.players.length, 5);
  assert.deepEqual(programState(next).match.blueTeamId, 'azure');
});
test('roster adoption changes nothing when an account belongs to another team or the game is incomplete', () => {
  const taken = observed(); taken.teams.find(t => t.id === 'jade')!.players[0].account = 'player 2#cn1';
  assert.throws(() => applyAction(taken, { type: 'adopt-roster', blueTeamId: 'azure' }), /另一支战队/);
  const short = observed(); short.players.pop(); assert.throws(() => applyAction(short, { type: 'adopt-roster', blueTeamId: 'azure' }));
  assert.throws(() => applyAction(observed(), { type: 'adopt-roster', blueTeamId: 'jade' }));
});

test('machine checks carry their own name, lapse with their evidence and never replace a person', () => {
  const s = fixture(), checks = new AutoChecks(), now = Date.now(); s.connections.obs.status = 'connected'; s.gameCaptureSize = { width: 1920, height: 1080 } as never;
  assert.equal(checks.apply(s, 50 * 1024 ** 3, now), true);
  assert.equal(s.production!.checks.data?.actor, AUTO_CHECK_ACTOR); assert.equal(s.production!.checks.disk?.actor, AUTO_CHECK_ACTOR); assert.equal(s.production!.checks.game?.actor, AUTO_CHECK_ACTOR);
  for (const human of ['audio', 'program', 'platform'] as const) assert.equal(s.production!.checks[human], undefined);
  assert.equal(checks.apply(s, 50 * 1024 ** 3, now + 1000), false);
  s.production!.checks.data = { fingerprint: checkFingerprint(s, 'data'), actor: '现场导播', at: new Date(now).toISOString(), note: '' };
  assert.equal(checks.apply(s, 1024, now + 60000), true);
  assert.equal(s.production!.checks.disk, undefined); assert.equal(s.production!.checks.data?.actor, '现场导播');
});

test('stream addresses split only when the key is unambiguous', () => {
  assert.deepEqual(splitStreamAddress('rtmp://live.example.com/app/key-123?sign=a&t=1'), { server: 'rtmp://live.example.com/app', key: 'key-123?sign=a&t=1' });
  assert.deepEqual(splitStreamAddress('服务器：rtmp://live.example.com/live/\n推流码：?streamname=1&key=2'), { server: 'rtmp://live.example.com/live/', key: '?streamname=1&key=2' });
  assert.deepEqual(splitStreamAddress('rtmps://a.example.com/x\nabcdefgh1234'), { server: 'rtmps://a.example.com/x', key: 'abcdefgh1234' });
  for (const text of ['rtmp://live.example.com/app', 'rtmp://live.example.com/app/', 'rtmp://live.example.com/a/b/', 'https://example.com/a/b', 'key-only-value', '']) assert.equal(splitStreamAddress(text), null);
});

test('the replay switch is written in place, keeps encoding and preserves the first backup', async () => {
  assert.equal(withReplayEnabled('[General]\r\nWidth=1\r\nEnableReplayApi=0\r\n[Other]\r\nEnableReplayApi=0'), '[General]\r\nWidth=1\r\nEnableReplayApi=1\r\n[Other]\r\nEnableReplayApi=0');
  assert.equal(replayEnabled(withReplayEnabled('[HUD]\nA=1')), true); assert.equal(replayEnabled(withReplayEnabled('[General]\nA=1\nEnableReplayApi=0\nEnableReplayApi=1')), true);
  const dir = await mkdtemp(path.join(tmpdir(), 'guanlan-replay-'));
  try {
    for (const [name, encode] of [['utf8', (t: string) => Buffer.from(t)], ['le', (t: string) => Buffer.from('\uFEFF' + t, 'utf16le')], ['be', (t: string) => Buffer.from('\uFEFF' + t, 'utf16le').swap16()]] as const) {
      const file = path.join(dir, `${name}.cfg`), original = encode('[General]\r\n名称=测试\r\n'); await writeFile(file, original);
      assert.equal((await enableReplayApi(file)).changed, true);
      assert.deepEqual(await readFile(file), encode('[General]\r\nEnableReplayApi=1\r\n名称=测试\r\n')); assert.deepEqual(await readFile(`${file}.guanlan-backup`), original);
      assert.equal((await enableReplayApi(file)).changed, false);
      await writeFile(file, encode('[General]\r\nEnableReplayApi=0\r\n')); await enableReplayApi(file); assert.deepEqual(await readFile(`${file}.guanlan-backup`), original);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('confirming the programme picture also answers the programme check', () => {
  const s = fixture(); s.production!.application = { ...(s.production!.application ?? {}), status: 'applied', version: s.production!.program!.version } as never;
  let next: BroadcastState; try { next = applyAction(s, { type: 'production', command: { op: 'confirm-picture', version: s.production!.program!.version } } as never); } catch (e) { assert.fail(String(e)); }
  assert.equal(next!.production!.checks.program?.fingerprint, checkFingerprint(next!, 'program'));
});

const drive = (d: AutoDirector, s: BroadcastState, from: number, seconds: number) => {
  const actions: string[] = [];
  for (let i = 0; i < seconds; i++) { const step = d.observe(fresh(s, from + i * 1000), from + i * 1000); if (!step) continue; actions.push(`${step.action}:${step.scene}`); s.previewScene = step.scene; if (step.action === 'take') { s.programScene = step.scene; s.production!.program = captureProgram(s); } }
  return actions;
};
test('a feed that drops out during the game never brings the line-up back on air', () => {
  const s = fixture(), now = Date.now(), d = director(s, now);
  assert.deepEqual(drive(d, s, now, 6), ['prepare:live', 'take:live']);
  s.production!.entry = 'loading'; s.connections.live.status = 'error'; assert.deepEqual(drive(d, s, now + 6000, 10), []);
  s.gameTime = 0; assert.deepEqual(drive(d, s, now + 16000, 10), []);
  s.gameTime = 900; s.production!.entry = 'live'; s.connections.live.status = 'connected'; assert.deepEqual(drive(d, s, now + 26000, 10), []);
});
test('a game that reappears some time after a restart is still treated as already running', () => {
  const s = fixture(), now = Date.now(), d = new AutoDirector(); s.programScene = s.previewScene = 'schedule';
  s.connections.live.status = 'disconnected'; s.connections.lcu.status = 'disconnected'; assert.deepEqual(drive(d, s, now, 5), []);
  s.connections.live.status = 'connected'; assert.deepEqual(drive(d, s, now + 5000, 12), ['prepare:live']); assert.equal(s.programScene, 'schedule');
});
test('from the second game on nothing goes on air by itself until the sides are settled', () => {
  const s = fixture(), now = Date.now(), d = director(s, now); assert.ok(s.match.game > 1);
  s.phase = 'draft'; s.programScene = s.previewScene = 'standby'; delete s.production!.sidesFor; s.production!.checks = {};
  assert.deepEqual(drive(d, s, now, 10), ['prepare:draft']);
  s.production!.sidesFor = productionKey(s); assert.deepEqual(drive(d, s, now + 10000, 3), ['take:draft']);
});
test('loading the next match shuts out samples of the game that just ended', () => {
  const s = finished('blue'), previous = currentGameResult(s)!, other = s.schedule.find(m => m.id !== previous.matchId && !m.tournament)!;
  const next = applyAction(s, { type: 'load-match', matchId: other.id }), sample = { players: previous.snapshot.players, gameTime: previous.snapshot.duration + 5, ended: true };
  assert.ok(next.awaitingNextGame); assert.equal(acceptNextGameSample(next, sample), false); assert.equal(acceptNextGameSample(next, { ...sample, ended: false }), false);
  const again = applyAction(next, { type: 'load-match', matchId: other.id }); assert.ok(again.awaitingNextGame, 'loading twice keeps the guard');
  assert.equal(acceptNextGameSample(again, { ...sample, ended: false, gameTime: 3 }), true);
});
