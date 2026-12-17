import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advanceTournaments, buildTournament, tournamentStandings, winTarget } from '../shared/tournaments';
import type { TournamentConfig, TournamentFormat } from '../shared/tournament-types';
import { applyAction, createSeed, normalizeSavedState } from './state';
import type { BroadcastState } from '../shared/types';
import { finalizeGame, acceptNextGameSample } from './game-results';
import { createFixture } from './test-support/fixture';

function fixture(format: TournamentFormat, n: number, overrides: Partial<TournamentConfig> = {}) {
  const s = createSeed();
  s.teams = Array.from({ length: n }, (_, i) => ({ id: `team-${i}`, name: `队伍 ${i}`, tag: `T${i}`, color: '#123456', players: [] }));
  s.match.blueTeamId = s.teams[0].id; s.match.redTeamId = s.teams[1].id;
  const config: TournamentConfig = { name: '完整赛事', format, teamIds: s.teams.map(t => t.id), bestOf: 'BO3', finalBestOf: 'BO5', startAt: '2026-10-22T10:00:00+08:00', intervalMinutes: 90, legs: 1, groupCount: 2, advancePerGroup: 2, swissRounds: Math.min(n - 1, 5), grandFinalReset: true, ...overrides };
  return applyAction(s, { type: 'create-tournament', config });
}
function play(s: BroadcastState, id: string, redWins = false) {
  const m = s.schedule.find(m => m.id === id)!;
  return applyAction(s, { type: 'set-tournament-result', matchId: id, blueScore: redWins ? 0 : winTarget(m.format), redScore: redWins ? winTarget(m.format) : 0, reason: '赛果核对' });
}
for (const format of ['single-elimination', 'double-elimination', 'round-robin', 'groups-knockout', 'swiss'] as const) {
  test(`${format}: complete tournaments with odd counts and byes survive reload, no self matches`, () => {
    for (const n of [2, 3, 4, 5, 7, 8, 13, 16, 31, 64]) {
      if (format === 'groups-knockout' && n < 4) continue;
      let s = fixture(format, n, { advancePerGroup: 1 });
      const expected = s.schedule.length;
      let played = 0;
      while (s.tournaments![0].status !== 'finished') {
        const ready = s.schedule.find(m => m.tournament!.state === 'ready' && m.status !== 'finished');
        assert.ok(ready, `${format}/${n}: no ready match at ${played}`);
        assert.notEqual(ready.blueTeamId, ready.redTeamId);
        s = play(s, ready.id, played++ % 3 === 0);
        assert.ok(played <= expected);
      }
      assert.ok(s.tournaments![0].championTeamId);
      const restored = normalizeSavedState(JSON.parse(JSON.stringify(s)));
      assert.deepEqual(restored.tournaments, s.tournaments);
      assert.deepEqual(restored.schedule, s.schedule);
      assert.equal(advanceTournaments(restored), false);
      if (format === 'single-elimination') assert.equal(played, n - 1);
      if (format === 'double-elimination') assert.ok(played === n * 2 - 2 || played === n * 2 - 1, `double ${n}: ${played}`);
      if (format === 'round-robin') assert.equal(played, n * (n - 1) / 2);
    }
  });
}
test('double round robin meets each opponent on both sides exactly once', () => {
  const s = fixture('round-robin', 7, { legs: 2 });
  assert.equal(s.schedule.length, 42);
  assert.equal(new Set(s.schedule.map(m => `${m.blueTeamId}/${m.redTeamId}`)).size, 42);
});
test('grand final reset is enabled only after the lower finalist wins', () => {
  for (const loses of [true, false]) {
    let s = fixture('double-elimination', 2);
    s = play(s, s.schedule[0].id);
    s = play(s, s.schedule[1].id, loses);
    assert.equal(s.schedule[2].tournament!.state, loses ? 'ready' : 'skipped');
  }
});
test('Swiss byes rotate and all pairings use unique teams; balanced rounds avoid rematches', () => {
  let s = fixture('swiss', 8, { swissRounds: 5 });
  const pairs = new Set<string>();
  for (let round = 1; round <= 5; round++) {
    const rows = s.schedule.filter(m => m.tournament!.round === round);
    assert.equal(new Set(rows.flatMap(m => [m.blueTeamId, m.redTeamId])).size, 8);
    for (const m of rows) {
      const key = [m.blueTeamId, m.redTeamId].sort().join('/');
      assert.ok(!pairs.has(key)); pairs.add(key); s = play(s, m.id);
    }
  }
  let odd = fixture('swiss', 7, { swissRounds: 6 });
  while (odd.tournaments![0].status !== 'finished') { const m = odd.schedule.find(m => m.tournament!.state === 'ready')!; odd = play(odd, m.id); }
  const byes = tournamentStandings(odd.tournaments![0], odd.schedule).map(r => r.byes);
  assert.equal(Math.max(...byes), 1); assert.equal(byes.reduce((a, b) => a + b), 6);
});
test('correction updates unplayed descendants and blocks changes to played descendants atomically', () => {
  let s = fixture('single-elimination', 4);
  s = play(s, s.schedule[0].id); s = play(s, s.schedule[1].id);
  const winner = s.schedule[2].blueTeamId;
  s = play(s, s.schedule[0].id, true);
  assert.notEqual(s.schedule[2].blueTeamId, winner);
  s = play(s, s.schedule[2].id);
  const before = JSON.stringify(s);
  assert.throws(() => play(s, s.schedule[0].id), /前序修订/);
  assert.equal(JSON.stringify(s), before);
});
test('legacy schedule editor cannot remove or forge generated matches; placeholders block load', () => {
  const s = fixture('single-elimination', 4);
  assert.throws(() => applyAction(s, { type: 'set-schedule', schedule: [] }), /整届赛事/);
  assert.throws(() => applyAction(s, { type: 'load-match', matchId: s.schedule[2].id }), /等待前序/);
  assert.deepEqual(applyAction(s, { type: 'set-schedule', schedule: s.schedule }).schedule, s.schedule);
});
test('batch teams and tournament creation are atomic and keep the previous programme', () => {
  const s = createSeed(), config = fixture('single-elimination', 4).tournaments![0].config;
  const next = applyAction(s, { type: 'create-tournament', config: { ...config, teamIds: [] }, newTeamNames: ['A', 'B', 'C'] });
  assert.equal(next.teams.length, 5); assert.equal(next.schedule.length, 3);
  assert.deepEqual(next.production!.program, s.production!.program);
  assert.throws(() => buildTournament('x', { ...config, teamIds: ['missing'] }, s.teams));
  assert.equal(s.schedule.length, 0);
});
test('automatically archived BO games advance the event and loading its next match rejects the old terminal frame', () => {
  let s = fixture('single-elimination', 4, { bestOf: 'BO1', finalBestOf: 'BO1' });
  s = applyAction(s, { type: 'load-match', matchId: s.schedule[0].id });
  const observed = createFixture();
  s.players = observed.players; s.players.forEach(p => { p.statsSource = 'api'; p.statsGameTime = 1800; });
  s.gameTime = 1800; s.events = [];
  const r = finalizeGame(s, { source: 'live', sourceGameId: 'event-game-1', winner: 'red', terminal: true })!;
  assert.equal(r.tournamentId, s.tournaments![0].id); assert.equal(s.schedule[2].blueTeamId, s.schedule[0].redTeamId);
  const next = applyAction(s, { type: 'load-match', matchId: s.schedule[1].id });
  assert.ok(next.awaitingNextGame);
  assert.equal(acceptNextGameSample(next, { players: r.snapshot.players, gameTime: 1800, ended: true, sourceGameId: r.sourceGameId }), false);
  assert.equal(acceptNextGameSample(next, { players: r.snapshot.players, gameTime: 0, ended: false, sourceGameId: 'event-game-2' }), true);
  assert.equal(next.gameResults!.length, 1);
  const remake = applyAction(s, { type: 'production', command: { op: 'remake', reason: '裁判宣布重赛' } });
  assert.equal(remake.schedule[0].blueScore, 0); assert.equal(remake.schedule[0].redScore, 0);
  assert.equal(remake.schedule[0].tournament!.state, 'ready'); assert.equal(remake.schedule[2].blueTeamId, '');
  assert.equal(remake.schedule[2].tournament!.state, 'waiting');
  assert.equal(remake.production!.invalidAttempts.at(-1)!.result!.id, r.id);
});

function changeEvent(s: BroadcastState, patch: Partial<TournamentConfig>, confirmRedraw = false, newTeamNames?: string[]) {
  const t = s.tournaments![0];
  return applyAction(s, { type: 'update-tournament', tournamentId: t.id, config: { ...t.config, ...patch }, confirmRedraw, newTeamNames });
}
function arrange(s: BroadcastState, index: number, patch: Record<string,unknown>) {
  const m = s.schedule[index];
  return applyAction(s, {type:'reschedule-tournament-match',matchId:m.id,scheduledAt:m.scheduledAt,format:m.format,...patch});
}
function batch(s: BroadcastState, matchIds: string[], patch: Record<string,unknown>) {
  return applyAction(s, {type:'update-tournament', tournamentId:s.tournaments![0].id, batch:{matchIds,...patch}});
}

test('event editor: six-team byes are safe to redraw, with explicit consent and stable identity', () => {
  const s = fixture('single-elimination',6), t = s.tournaments![0];
  assert.equal(s.schedule.filter(m=>m.tournament?.state==='bye').length,2);
  const previous = JSON.stringify(s);
  assert.throws(()=>changeEvent(s,{format:'round-robin'},false,['新队']),/重新编排/);
  assert.equal(JSON.stringify(s),previous);
  const updated = changeEvent(s,{format:'round-robin',name:'循环新赛季'},true,['新队']);
  assert.equal(updated.schedule.length,21);
  assert.equal(updated.tournaments![0].id,t.id);
  assert.equal(updated.tournaments![0].createdAt,t.createdAt);
  assert.equal(updated.tournaments![0].config.teamIds.length,7);
  assert.deepEqual(updated.production!.program,s.production!.program);
  assert.deepEqual(normalizeSavedState(JSON.parse(JSON.stringify(updated))).schedule,updated.schedule);
});

test('event editor: change defaults for open matches and preserve individual timing, titles and completed scores', () => {
  let s = fixture('single-elimination',8);
  s = play(s,s.schedule[0].id,true);
  const time = '2027-01-01T04:30:00.000Z';
  s = arrange(s,1,{format:'BO1',scheduledAt:time,venue:'副台',label:'八强焦点战',note:'核对名单'});
  const first = structuredClone(s.schedule[0]);
  s = changeEvent(s,{name:'冬季赛'});
  assert.equal(s.schedule[1].title,'冬季赛 · 八强焦点战');
  assert.equal(s.schedule[1].format,'BO1');
  assert.equal(s.schedule[1].scheduledAt,time);
  s = changeEvent(s,{startAt:time,intervalMinutes:30,bestOf:'BO5',finalBestOf:'BO7'});
  assert.deepEqual(s.schedule[0],{...first,title:first.title.replace('完整赛事','冬季赛')});
  assert.equal(s.schedule[1].format,'BO5');
  assert.equal(s.schedule[1].tournament!.venue,'副台');
  assert.equal(s.schedule[2].scheduledAt,'2027-01-01T05:00:00.000Z');
  assert.equal(s.schedule.at(-1)!.format,'BO7');
  assert.throws(()=>changeEvent(s,{teamIds:[...s.tournaments![0].config.teamIds].reverse()},true),/载入或记录/);
  assert.throws(()=>arrange(s,0,{scheduledAt:time}),/原开赛时间/);
  s = arrange(s,1,{label:'',note:'',venue:''});
  assert.match(s.schedule[1].title,/冬季赛 · 淘汰赛/);
  assert.equal(s.schedule[1].tournament!.note,undefined);
});

test('event editor: schedule a simultaneous round, shift selected rows, reject mixed events and locked rows atomically', () => {
  let s = fixture('single-elimination',4);
  s = applyAction(s,{type:'create-tournament',config:{...s.tournaments![0].config,name:'其他赛事'}});
  const ids = s.schedule.map(m=>m.id), before = structuredClone(s.schedule);
  const startAt='2027-01-02T03:04:00.000Z';
  s = batch(s,ids.slice(0,2),{startAt,intervalMinutes:0,format:'BO1',venue:'主会场'});
  assert.deepEqual(s.schedule.slice(0,2).map(m=>[m.scheduledAt,m.format,m.tournament!.venue]),Array(2).fill([startAt,'BO1','主会场']));
  s = batch(s,[ids[1]],{shiftMinutes:-15,venue:''});
  assert.equal(s.schedule[1].scheduledAt,'2027-01-02T02:49:00.000Z');
  assert.equal(s.schedule[1].tournament!.venue,undefined);
  assert.deepEqual(s.schedule.slice(2),before.slice(2));
  s=play(s,ids[0]);
  const saved=JSON.stringify(s);
  for(const selection of [[ids[1],ids[0]],[ids[1],ids[3]],[ids[1],ids[1]],[]]) {
    assert.throws(()=>batch(s,selection,{shiftMinutes:60}),/待赛场次|有效对阵/);
  }
  assert.throws(()=>batch(s,[ids[1]],{shiftMinutes:10,startAt,intervalMinutes:9}),/不能同时/);
  assert.throws(()=>batch(s,[ids[1]],{format:'BO9'}),/BO1/);
  assert.equal(JSON.stringify(s),saved);
});

test('event editor: moving two first round seeds exchanges opponents without duplicating teams', () => {
  let s = fixture('single-elimination',8);
  const original = structuredClone(s.schedule);
  const pairing=[original[2].redTeamId,original[3].blueTeamId];
  s = arrange(s,0,{pairing});
  assert.deepEqual([s.schedule[0].blueTeamId,s.schedule[0].redTeamId],pairing);
  assert.equal(s.schedule[2].redTeamId,original[0].blueTeamId);
  assert.equal(s.schedule[3].blueTeamId,original[0].redTeamId);
  assert.equal(new Set(s.schedule.slice(0,4).flatMap(m=>[m.blueTeamId,m.redTeamId])).size,8);
  assert.throws(()=>arrange(s,1,{pairing:[pairing[0],pairing[0]]}),/不同/);
  s = play(s,s.schedule[0].id,true);
  assert.throws(()=>arrange(s,1,{pairing}),/另一场/);
  assert.equal(s.schedule[4].blueTeamId,pairing[1]);
  assert.deepEqual(normalizeSavedState(JSON.parse(JSON.stringify(s))).schedule,s.schedule);
});

test('event editor: swaps survive re-resolution, Swiss progression and grand-final reset rules', () => {
  let s = fixture('swiss',6);
  const original = s.schedule[0];
  s = arrange(s,0,{swapSides:true});
  assert.equal(s.schedule[0].blueTeamId,original.redTeamId);
  for (const match of s.schedule.slice(0,3)) s=play(s,match.id);
  assert.equal(s.schedule[0].redTeamId,original.blueTeamId);
  assert.equal(s.schedule[3].tournament!.state,'ready');
  for (const redWins of [false,true]) {
    let d=fixture('double-elimination',2);
    d=play(d,d.schedule[0].id);
    d=arrange(d,1,{swapSides:true});
    d=play(d,d.schedule[1].id,redWins);
    assert.equal(d.schedule[2].tournament!.state,redWins?'skipped':'ready');
  }
});

test('event editor: undo a 0:2 manual result, log the reason and protect all loaded descendants', () => {
  let s = fixture('single-elimination',4);
  const matchId=s.schedule[0].id;
  const clear = {type:'clear-tournament-result',matchId,reason:'副台记错场次'};
  assert.throws(()=>applyAction(s,clear),/人工补录/);
  s = play(s,matchId,true);
  assert.throws(()=>applyAction(s,{...clear,reason:'  '}),/原因/);
  const next=applyAction(s,clear);
  assert.equal(next.schedule[0].tournament!.state,'ready');
  assert.equal(next.schedule[0].redScore,0);
  assert.equal(next.schedule[2].blueTeamId,'');
  const receipt=next.tournaments![0].history.at(-1)!;
  assert.equal(receipt.cleared,true);
  assert.equal(receipt.reason,clear.reason);
  assert.deepEqual(receipt.before,[0,2]);
  s=play(s,s.schedule[1].id);
  const loaded=applyAction(s,{type:'load-match',matchId:s.schedule[2].id});
  assert.throws(()=>applyAction(loaded,clear),/前序修订/);
  assert.throws(()=>arrange(loaded,2,{swapSides:true}),/已载入/);
  assert.throws(()=>play(loaded,loaded.schedule[2].id),/载入导播台/);
  const taken=applyAction(loaded,{type:'take',scene:'standby'});
  assert.ok(taken.production!.program);
  taken.match.seriesId='another-workbench';
  assert.throws(()=>applyAction(taken,clear),/前序修订/);
  const done=play(s,s.schedule[2].id);
  assert.throws(()=>applyAction(done,clear),/前序修订/);
  assert.equal(done.tournaments![0].status,'finished');
});

test('event editor: moving an event out of and back into the directory changes no fixtures', () => {
  const s=fixture('single-elimination',4), id=s.tournaments![0].id;
  const archived=applyAction(s,{type:'archive-tournament',tournamentId:id,archived:true});
  assert.ok(archived.tournaments![0].archivedAt);
  const restored=applyAction(normalizeSavedState(JSON.parse(JSON.stringify(archived))),{type:'archive-tournament',tournamentId:id,archived:false});
  assert.deepEqual(restored.tournaments,s.tournaments);
  assert.deepEqual(restored.schedule,s.schedule);
  assert.deepEqual(archived.production!.program,s.production!.program);
  assert.deepEqual(restored.production!.program,JSON.parse(JSON.stringify(s.production!.program)));
});
