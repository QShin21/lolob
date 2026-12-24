import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAction, normalizeSavedState } from './state';
import { fixture, play } from './tournament-fixture.test';
import { arrangementWarnings, previewArrangement, sourceEntry } from '../shared/tournament-arrange';
import { advancement, matchDays } from '../shared/tournament-focus';
import { bracketLayout } from '../shared/tournament-bracket';
import { defaultSchedule } from '../shared/tournament-schedule';
import type { AdjustCommand, ArrangeCommand } from '../shared/tournament-types';
import type { BroadcastState, Match } from '../shared/types';

const event = (s: BroadcastState) => s.tournaments![0];
const team = (teamId: string) => ({ kind: 'team' as const, teamId });
const arrange = (s: BroadcastState, command: ArrangeCommand) => applyAction(s, { type: 'arrange-tournament', tournamentId: event(s).id, command });
const adjust = (s: BroadcastState, command: AdjustCommand) => applyAction(s, { type: 'adjust-tournament', tournamentId: event(s).id, command });
const score = (s: BroadcastState, m: Match, side: 'blue' | 'red') => applyAction(s, { type: 'set-tournament-result', matchId: m.id, blueScore: side === 'blue' ? 2 : 0, redScore: side === 'red' ? 2 : 0 });
const byRound = (s: BroadcastState, stage: string, round: number) => s.schedule.filter(m => m.tournament!.stage === stage && m.tournament!.round === round);
const at = (s: BroadcastState, id: string) => s.schedule.find(m => m.id === id)!;
const sides = (m: Match) => [m.blueTeamId, m.redTeamId];
const extra = (blue: string, red: string, counts: boolean, more = {}): ArrangeCommand => ({ op: 'add-match', label: '加赛', blue: team(blue), red: team(red), format: 'BO3', scheduledAt: '2027-03-01T04:00:00.000Z', counts, reason: '测试', ...more });

test('the decider follows the finalist who is still undefeated, whatever side a manual change gave them', () => {
  for (const swap of [false, true]) for (const byTeam of [false, true]) {
    let s = fixture('double-elimination', 4, { grandFinalReset: true, bestOf: 'BO3', finalBestOf: 'BO3' });
    const final = () => s.schedule.find(m => m.tournament!.stage === 'final')!;
    while (final().tournament!.state !== 'ready') s = play(s, s.schedule.find(m => m.tournament!.state === 'ready')!.id);
    const [upper, lower] = sides(final());
    if (byTeam) s = arrange(s, { op: 'pair', matchId: final().id, blue: team(lower), red: team(upper) });
    else s = arrange(s, { op: 'pair', matchId: final().id, blue: sourceEntry(final(), 'red'), red: sourceEntry(final(), 'blue') });
    if (swap) s = applyAction(s, { type: 'reschedule-tournament-match', matchId: final().id, scheduledAt: final().scheduledAt, format: 'BO3', swapSides: true });
    const lowerSide = final().blueTeamId === lower ? 'blue' : 'red';
    const reset = (value: BroadcastState) => value.schedule.find(m => m.tournament!.stage === 'reset')!;
    const won = score(s, final(), lowerSide);
    assert.equal(reset(won).tournament!.state, 'ready');
    assert.equal(event(won).status, 'live');
    const lost = score(s, final(), lowerSide === 'blue' ? 'red' : 'blue');
    assert.equal(reset(lost).tournament!.state, 'skipped');
    assert.equal(event(lost).championTeamId, upper);
  }
});

test('teams chosen for a later Swiss round are left out of the automatic pairs', () => {
  for (const n of [4, 5, 7, 8]) for (let k = 0; k < n; k++) for (const slot of [0, 1]) {
    let s = fixture('swiss', n, { swissRounds: 2, bestOf: 'BO3' });
    const chosen = event(s).config.teamIds[k], second = byRound(s, 'swiss', 2)[slot];
    s = arrange(s, { op: 'pair', matchId: second.id, blue: team(chosen) });
    for (const m of byRound(s, 'swiss', 1)) if (at(s, m.id).tournament!.state === 'ready') s = score(s, at(s, m.id), 'blue');
    const drawn = byRound(s, 'swiss', 2).flatMap(sides).filter(Boolean);
    assert.deepEqual([...drawn].sort(), [...event(s).config.teamIds].sort(), `${n} teams, ${k} in match ${slot}`);
    assert.equal(at(s, second.id).blueTeamId, chosen);
    const met = byRound(s, 'swiss', 1).map(m => sides(m).sort().join());
    assert.ok(byRound(s, 'swiss', 2).every(m => m.tournament!.state === 'bye' || !met.includes(sides(m).sort().join())), 'no avoidable rematch');
    assert.ok(!arrangementWarnings(s, event(s)).some(w => ['duplicate', 'idle', 'rematch'].includes(w.kind)));
    const saved = JSON.parse(JSON.stringify(s));
    assert.deepEqual(normalizeSavedState(structuredClone(saved)).schedule, saved.schedule);
  }
});

test('a hand-picked bye and two hand-picked teams still leave every other team one match', () => {
  let s = fixture('swiss', 6, { swissRounds: 2, bestOf: 'BO3' });
  const ids = event(s).config.teamIds, [a, b] = byRound(s, 'swiss', 2);
  s = arrange(s, { op: 'pair', matchId: a.id, blue: team(ids[2]), red: team(ids[4]) });
  s = arrange(s, { op: 'pair', matchId: b.id, red: { kind: 'bye' } });
  for (const m of byRound(s, 'swiss', 1)) s = score(s, at(s, m.id), 'red');
  const drawn = byRound(s, 'swiss', 2).flatMap(sides).filter(Boolean);
  assert.equal(new Set(drawn).size, drawn.length);
  assert.deepEqual(sides(at(s, a.id)), [ids[2], ids[4]]);
  assert.equal(at(s, b.id).tournament!.state, 'bye');
  assert.equal(drawn.length, 5, 'one seat is a bye, so one team has to sit out');
  assert.ok(arrangementWarnings(s, event(s)).some(w => w.kind === 'idle'));
});

test('an edit that drew a Swiss round cannot be taken back once that round has been played', () => {
  let s = fixture('swiss', 4, { swissRounds: 2, bestOf: 'BO3' });
  const [first, other] = byRound(s, 'swiss', 1);
  s = arrange(s, extra(first.blueTeamId, first.redTeamId, true));
  s = score(s, at(s, first.id), 'blue');
  s = adjust(s, { op: 'withdraw-team', teamId: other.blueTeamId, reason: '测试' });
  const next = byRound(s, 'swiss', 2).find(m => m.tournament!.state === 'ready')!;
  assert.ok(next, 'the walkover completes round one');
  const back = arrange(s, { op: 'undo' });
  assert.ok(byRound(back, 'swiss', 2).every(m => m.tournament!.state === 'waiting'), 'still possible before it is played');
  const played = score(s, next, 'blue');
  assert.throws(() => arrange(played, { op: 'undo' }), new RegExp(next.title));
  // Rounds drawn later by ordinary results are none of the edit's business.
  let later = arrange(fixture('swiss', 4, { swissRounds: 2, bestOf: 'BO3' }), extra(first.blueTeamId, first.redTeamId, false));
  for (const m of byRound(later, 'swiss', 1)) later = score(later, at(later, m.id), 'blue');
  later = score(later, byRound(later, 'swiss', 2)[0], 'blue');
  assert.equal(arrange(later, { op: 'undo' }).schedule.length, later.schedule.length - 1);
});

test('a Swiss round reordered by an older version keeps its pairs, results and champion', () => {
  let s = fixture('swiss', 4, { swissRounds: 1, bestOf: 'BO3' });
  for (const m of [...s.schedule]) s = score(s, at(s, m.id), 'blue');
  const saved: BroadcastState = JSON.parse(JSON.stringify(s)), [a, b] = saved.schedule;
  // What 2.1.2 stored after its list was reordered: seat numbers follow the matches, pairs follow the list.
  [a.tournament!.blue, a.tournament!.red, b.tournament!.blue, b.tournament!.red] = [b.tournament!.blue, b.tournament!.red, a.tournament!.blue, a.tournament!.red];
  const loaded = normalizeSavedState(structuredClone(saved));
  assert.equal(event(loaded).status, 'finished');
  assert.equal(event(loaded).championTeamId, event(s).championTeamId);
  assert.equal(event(loaded).blockedReason, undefined);
  assert.deepEqual(loaded.schedule.map(sides), saved.schedule.map(sides));
  applyAction(loaded, { type: 'archive-tournament', tournamentId: event(loaded).id, archived: true });
  // The order used by this version is left alone.
  const reordered: BroadcastState = JSON.parse(JSON.stringify(s));
  reordered.schedule.reverse();
  assert.deepEqual(normalizeSavedState(structuredClone(reordered)).schedule, reordered.schedule);
});

for (const planned of [true, false]) test(`matches added by a new grouping finish before the knockout starts (${planned ? 'daily plan' : 'fixed interval'})`, () => {
  const s = fixture('groups-knockout', 6, { groupCount: 2, advancePerGroup: 1, bestOf: 'BO1', finalBestOf: 'BO3', startAt: '2027-01-01T02:00:00.000Z', intervalMinutes: 60,
    ...(planned ? { schedule: { ...defaultSchedule(480), minutes: { BO1: 60, BO3: 60, BO5: 60, BO7: 60 }, restMinutes: 15 } } : { schedule: undefined }) });
  const groups = structuredClone(event(s).groups);
  groups[1].teamIds.push(groups[0].teamIds.pop()!);
  const next = arrange(s, { op: 'groups', groups });
  const end = Math.max(...next.schedule.filter(m => m.tournament!.stage === 'group').map(m => Date.parse(m.scheduledAt) + 3600_000));
  const final = next.schedule.find(m => m.tournament!.stage === 'knockout')!;
  assert.ok(Date.parse(final.scheduledAt) >= end, `${final.scheduledAt} after ${new Date(end).toISOString()}`);
  assert.ok(!arrangementWarnings(next, event(next)).some(w => w.kind === 'time'));
  assert.deepEqual(arrange(next, { op: 'undo' }).schedule, s.schedule, 'taking it back returns the times as well');
  const moved = applyAction(next, { type: 'reschedule-tournament-match', matchId: final.id, scheduledAt: '2027-02-01T04:00:00.000Z', format: final.format });
  assert.equal(at(arrange(moved, { op: 'undo' }), final.id).scheduledAt, '2027-02-01T04:00:00.000Z', 'a time chosen since then stays');
});

test('rescheduling part of a bracket never overtakes the matches that follow', () => {
  const s = fixture('single-elimination', 4, { schedule: defaultSchedule(480), startAt: '2027-01-01T02:00:00.000Z' });
  const semis = byRound(s, 'knockout', 1), final = byRound(s, 'knockout', 2)[0];
  const reflow = (matchIds: string[]) => applyAction(s, { type: 'update-tournament', tournamentId: event(s).id, reflow: { from: '2027-01-05T02:00:00.000Z', matchIds } });
  assert.throws(() => reflow(semis.map(m => m.id)), /早于前序场次/);
  const all = reflow([...semis, final].map(m => m.id));
  assert.ok(Date.parse(at(all, final.id).scheduledAt) > Date.parse(at(all, semis[1].id).scheduledAt));
  const early = applyAction(s, { type: 'reschedule-tournament-match', matchId: final.id, scheduledAt: '2026-12-31T02:00:00.000Z', format: final.format });
  assert.ok(arrangementWarnings(early, event(early)).some(w => w.kind === 'time' && w.matchId === final.id));
});

test('a match decided by a withdrawal cannot be loaded', () => {
  let s = fixture('single-elimination', 4);
  const m = s.schedule[0];
  s = adjust(s, { op: 'withdraw-team', teamId: m.blueTeamId, reason: '伤病' });
  assert.equal(at(s, m.id).tournament!.state, 'complete');
  assert.throws(() => applyAction(s, { type: 'load-match', matchId: m.id }), /退赛/);
});

test('restoring the automatic pairing after a new grouping stays inside the group', () => {
  let s = fixture('groups-knockout', 8, { groupCount: 2, advancePerGroup: 2 });
  const [one, two] = s.schedule.filter(m => m.tournament!.group === 'A' && m.tournament!.round === 1);
  const leaving = one.blueTeamId;
  s = arrange(s, { op: 'pair', matchId: one.id, blue: team(two.blueTeamId), exchange: true });
  const groups = structuredClone(event(s).groups), [a, b] = groups.map(g => g.teamIds), incoming = b[0];
  a[a.indexOf(leaving)] = incoming; b[0] = leaving;
  s = arrange(s, { op: 'groups', groups });
  s = arrange(s, { op: 'restore', matchIds: s.schedule.filter(m => m.tournament!.stage === 'group').map(m => m.id) });
  for (const g of event(s).groups) {
    const own = s.schedule.filter(m => m.tournament!.stage === 'group' && m.tournament!.group === g.id);
    assert.ok(own.flatMap(sides).every(id => g.teamIds.includes(id)), g.id);
    assert.equal(new Set(own.map(m => sides(m).sort().join())).size, 6);
  }
});

test('a grouping that removes a place used by another match is refused', () => {
  let s = fixture('groups-knockout', 6, { groupCount: 2, advancePerGroup: 1 });
  s = arrange(s, { ...extra('', '', false), blue: { kind: 'rank', group: 'A', rank: 3 }, red: { kind: 'rank', group: 'B', rank: 3 } } as ArrangeCommand);
  const groups = structuredClone(event(s).groups);
  groups[1].teamIds.push(groups[0].teamIds.pop()!);
  assert.throws(() => arrange(s, { op: 'groups', groups }), /加赛.*A 组第 3 名/);
});

test('exchanging teams looks for an open match and never reaches into another extra match', () => {
  let s = fixture('round-robin', 6);
  const [one, two] = byRound(s, 'league', 1), ids = event(s).config.teamIds;
  s = score(s, two, 'blue');
  const command: ArrangeCommand = { op: 'pair', matchId: one.id, blue: team(two.blueTeamId) };
  assert.throws(() => arrange(s, { ...command, exchange: true }), /已载入或记录赛果/);
  assert.equal(at(arrange(s, { ...command, exchange: false }), one.id).blueTeamId, two.blueTeamId);
  s = arrange(arrange(s, extra(ids[0], ids[1], true)), extra(ids[2], ids[3], true));
  const [x, y] = s.schedule.filter(m => m.tournament!.stage === 'extra');
  s = arrange(s, { op: 'pair', matchId: x.id, blue: team(ids[2]), exchange: true });
  assert.deepEqual(sides(at(s, y.id)), [ids[2], ids[3]]);
});

test('a chain of byes across a large bracket is followed in one pass', () => {
  let s = fixture('single-elimination', 64);
  const first = byRound(s, 'knockout', 1);
  for (let i = 24; i > 1; i--) s = arrange(s, { op: 'pair', matchId: first[i - 1].id, blue: { kind: 'winner', matchId: first[i - 2].id }, red: { kind: 'bye' }, exchange: false });
  const start = performance.now();
  const next = advancement(s.schedule, at(s, first[0].id));
  const layout = bracketLayout(s.schedule);
  assert.ok(performance.now() - start < 500, 'the whole bracket resolves without repeated walks');
  assert.equal(next.winner?.tournament!.round, 2);
  assert.ok(layout.links.some(l => l.from === first[0].id));
});

test('byes stay reachable: a day list can include matches without two teams', () => {
  const s = fixture('single-elimination', 3), bye = s.schedule.find(m => m.tournament!.state === 'bye')!;
  assert.ok(!matchDays(event(s), s.schedule).some(d => d.matches.includes(bye)));
  const days = matchDays(event(s), s.schedule, true);
  assert.ok(days.some(d => d.matches.includes(bye)));
  assert.equal(days.reduce((sum, d) => sum + d.open, 0), 2, 'byes are not counted as work left');
  const preview = previewArrangement(s, { type: 'arrange-tournament', tournamentId: event(s).id, command: { op: 'pair', matchId: bye.id, red: team(s.schedule.find(m => m.tournament!.state === 'ready')!.blueTeamId), exchange: false } });
  assert.equal(preview.error, undefined);
});

const withExtra = (s: BroadcastState, blue: string, red: string, counts = false) => {
  s = arrange(s, extra(blue, red, counts));
  return [s, s.schedule.find(m => m.tournament!.stage === 'extra' && m.blueTeamId === blue && m.redTeamId === red)!.id] as const;
};
const everyoneOnce = (s: BroadcastState, round: number) => assert.deepEqual(byRound(s, 'swiss', round).flatMap(sides).filter(Boolean).sort(), [...event(s).config.teamIds].sort());
const winBlue = (s: BroadcastState, round: number) => { for (const m of byRound(s, 'swiss', round)) if (at(s, m.id).tournament!.state === 'ready') s = score(s, at(s, m.id), 'blue'); return s; };
const hour = 3600_000, day1 = '2027-01-01T02:00:00.000Z';

test('exchanging a hand-picked team between matches of a later Swiss round frees its first seat', () => {
  let s = fixture('swiss', 4, { swissRounds: 2, bestOf: 'BO3' });
  const chosen = byRound(s, 'swiss', 1)[0].redTeamId, [a, b] = byRound(s, 'swiss', 2);
  s = arrange(s, { op: 'pair', matchId: a.id, blue: team(chosen) });
  s = arrange(s, { op: 'pair', matchId: b.id, blue: team(chosen), exchange: true });
  s = winBlue(s, 1);
  everyoneOnce(s, 2);
  assert.equal(at(s, b.id).blueTeamId, chosen);
});

test('a Swiss round waits for a hand-picked source instead of pairing its team twice', () => {
  for (const group of [0, 1]) for (const winner of ['blue', 'red'] as const) {
    let s = fixture('swiss', 4, { swissRounds: 2, bestOf: 'BO3' });
    const pick = byRound(s, 'swiss', 1)[group], second = byRound(s, 'swiss', 2)[0];
    const [next, id] = withExtra(s, pick.blueTeamId, pick.redTeamId);
    s = winBlue(arrange(next, { op: 'pair', matchId: second.id, blue: { kind: 'winner', matchId: id } }), 1);
    assert.ok(byRound(s, 'swiss', 2).every(m => m.tournament!.state === 'waiting'));
    s = score(s, at(s, id), winner);
    everyoneOnce(s, 2);
    assert.equal(at(s, second.id).blueTeamId, winner === 'blue' ? pick.blueTeamId : pick.redTeamId);
  }
  const s = fixture('swiss', 4, { swissRounds: 2 }), [a, b] = byRound(s, 'swiss', 2);
  assert.throws(() => arrange(s, { op: 'pair', matchId: a.id, blue: { kind: 'winner', matchId: b.id } }), /循环依赖/);
});

test('the bye next to hand-picked teams goes to whoever avoids a second bye and a rematch', () => {
  let s = fixture('swiss', 3, { swissRounds: 2, bestOf: 'BO3' });
  const first = byRound(s, 'swiss', 1).find(m => m.tournament!.state === 'ready')!, rested = byRound(s, 'swiss', 1).find(m => m.tournament!.state === 'bye')!;
  const [a, b] = byRound(s, 'swiss', 2), idle = rested.blueTeamId || rested.redTeamId;
  s = arrange(s, { op: 'pair', matchId: a.id, blue: team(first.redTeamId) });
  s = arrange(s, { op: 'pair', matchId: b.id, blue: team(idle) });
  s = score(s, at(s, first.id), 'blue');
  assert.equal(at(s, a.id).tournament!.state, 'bye');
  assert.deepEqual(sides(at(s, b.id)), [idle, first.blueTeamId]);
});

test('a played Swiss round never ends up behind an open one', () => {
  let s = fixture('swiss', 4, { swissRounds: 2, bestOf: 'BO3' });
  const [first, other] = byRound(s, 'swiss', 1);
  s = arrange(s, extra(first.blueTeamId, first.redTeamId, true));
  s = adjust(s, { op: 'withdraw-team', teamId: other.blueTeamId, reason: '测试' });
  s = score(s, at(s, first.id), 'blue');
  const next = byRound(s, 'swiss', 2).find(m => m.tournament!.state === 'ready')!;
  assert.ok(byRound(arrange(s, { op: 'undo' }), 'swiss', 2).every(m => m.tournament!.state === 'waiting'));
  s = score(s, next, 'blue');
  assert.throws(() => arrange(s, { op: 'undo' }), /前面的轮次/);
  assert.throws(() => adjust(s, { op: 'reinstate-team', teamId: other.blueTeamId, reason: '测试' }), /前面的轮次/);
});

test('partial rescheduling respects new match lengths and the planned rest', () => {
  const minutes = { BO1: 60, BO3: 60, BO5: 60, BO7: 60 };
  const make = (restMinutes: number) => fixture('single-elimination', 4, { bestOf: 'BO1', finalBestOf: 'BO3', startAt: day1, schedule: { ...defaultSchedule(480), minutes, restMinutes, venues: ['主舞台'] } });
  let s = make(0);
  const second = () => byRound(s, 'knockout', 1)[1].id;
  const reflow = (state: BroadcastState, from: string, more = {}) => applyAction(state, { type: 'update-tournament', tournamentId: event(state).id, reflow: { from, matchIds: [second()], ...more } });
  assert.throws(() => reflow(s, '2027-01-02T02:00:00.000Z', { schedule: { ...event(s).config.schedule!, minutes: { ...minutes, BO1: 90 } } }), /一并选中/);
  s = make(15);
  const final = byRound(s, 'knockout', 2)[0];
  assert.throws(() => reflow(s, new Date(Date.parse(final.scheduledAt) - hour).toISOString()), /一并选中/);
  const close = applyAction(s, { type: 'reschedule-tournament-match', matchId: final.id, scheduledAt: new Date(Date.parse(at(s, second()).scheduledAt) + hour).toISOString(), format: 'BO3' });
  assert.ok(arrangementWarnings(close, event(close)).some(w => w.matchId === final.id && /不足 15 分钟/.test(w.text)));
});

test('a new grouping keeps sides that follow another match', () => {
  let s = fixture('groups-knockout', 8, { groupCount: 2, advancePerGroup: 2 });
  const [a, moving, c, d] = event(s).groups[0].teamIds;
  const [next, id] = withExtra(s, a, d);
  s = score(next, at(next, id), 'blue');
  const target = s.schedule.find(m => m.tournament!.stage === 'group' && sides(m).includes(a) && sides(m).includes(c))!, side = target.blueTeamId === a ? 'blue' : 'red';
  s = arrange(s, { op: 'pair', matchId: target.id, [side]: { kind: 'winner', matchId: id }, exchange: false });
  const groups = structuredClone(event(s).groups);
  groups[1].teamIds.push(...groups[0].teamIds.splice(groups[0].teamIds.indexOf(moving), 1));
  s = arrange(s, { op: 'groups', groups });
  assert.deepEqual(sourceEntry(at(s, target.id), side), { kind: 'winner', matchId: id });
  s = applyAction(s, { type: 'set-tournament-result', matchId: id, blueScore: 0, redScore: 2, reason: '更正' });
  assert.equal(at(s, target.id)[`${side}TeamId`], d);
});

test('a new grouping moves only the matches that would start too early, says so, and can be taken back', () => {
  const minutes = { BO1: 60, BO3: 60, BO5: 60, BO7: 60 };
  let s = fixture('groups-knockout', 6, { groupCount: 2, advancePerGroup: 2, startAt: day1, schedule: { ...defaultSchedule(480), minutes, restMinutes: 15, venues: ['主舞台'] } });
  const semis = byRound(s, 'knockout', 1), final = byRound(s, 'knockout', 2)[0], chosen = '2027-01-20T02:00:00.000Z';
  s = applyAction(s, { type: 'reschedule-tournament-match', matchId: final.id, scheduledAt: chosen, format: final.format });
  const groups = structuredClone(event(s).groups);
  groups[1].teamIds.push(groups[0].teamIds.pop()!);
  const command: ArrangeCommand = { op: 'groups', groups };
  const next = arrange(s, command), preview = previewArrangement(s, { type: 'arrange-tournament', tournamentId: event(s).id, command });
  assert.equal(at(next, final.id).scheduledAt, chosen);
  const moved = semis.filter(m => at(next, m.id).scheduledAt !== at(s, m.id).scheduledAt).map(m => m.id);
  assert.ok(moved.length);
  assert.deepEqual(preview.changes.filter(c => c.moved).map(c => c.matchId).sort(), moved.sort());
  const elsewhere = applyAction(next, { type: 'reschedule-tournament-match', matchId: moved[0], scheduledAt: at(next, moved[0]).scheduledAt, format: at(next, moved[0]).format, venue: '副舞台' });
  const back = at(arrange(JSON.parse(JSON.stringify(elsewhere)), { op: 'undo' }), moved[0]);
  assert.equal(back.scheduledAt, at(s, moved[0]).scheduledAt, 'the stage was changed, the time still returns');
  assert.equal(back.tournament!.venue, '副舞台');
});

test('without a daily plan, a postponed final passes over an extra match on the same stage', () => {
  let s = fixture('groups-knockout', 6, { groupCount: 2, advancePerGroup: 1, startAt: day1, intervalMinutes: 60, schedule: undefined });
  const ids = event(s).config.teamIds, final = byRound(s, 'knockout', 1)[0], busy = new Date(Date.parse(day1) + 9 * hour).toISOString();
  s = arrange(s, extra(ids[0], ids[1], false, { scheduledAt: busy }));
  const groups = structuredClone(event(s).groups);
  groups[1].teamIds.push(groups[0].teamIds.pop()!);
  s = arrange(s, { op: 'groups', groups });
  assert.equal(at(s, final.id).scheduledAt, new Date(Date.parse(busy) + hour).toISOString());
});

test('a match already decided by a withdrawal does not stop the others from being rescheduled', () => {
  let s = fixture('swiss', 4, { swissRounds: 2, startAt: day1, schedule: defaultSchedule(480) });
  const ids = event(s).config.teamIds, second = byRound(s, 'swiss', 2)[0];
  s = arrange(s, { op: 'pair', matchId: second.id, blue: team(ids[0]), red: team(ids[2]) });
  s = adjust(s, { op: 'withdraw-team', teamId: ids[0], reason: '测试' });
  assert.ok(at(s, second.id).tournament!.walkoverTeamId);
  const matchIds = s.schedule.filter(m => ['ready', 'waiting'].includes(m.tournament!.state)).map(m => m.id), from = '2027-01-08T02:00:00.000Z';
  const next = applyAction(s, { type: 'update-tournament', tournamentId: event(s).id, reflow: { from, matchIds } });
  assert.ok(matchIds.every(id => at(next, id).scheduledAt >= from));
});

test('taking back an edit that let a round with exchanged seats be drawn opens the round again', () => {
  let s = fixture('swiss', 4, { swissRounds: 2, bestOf: 'BO3' });
  const [first, other] = byRound(s, 'swiss', 1), [a, b] = byRound(s, 'swiss', 2);
  s = arrange(s, { op: 'pair', matchId: a.id, blue: team(first.redTeamId), red: team(first.blueTeamId) });
  s = arrange(s, { op: 'pair', matchId: b.id, blue: team(first.redTeamId), exchange: true });
  s = arrange(s, { op: 'pair', matchId: b.id, red: team(first.blueTeamId), exchange: true });
  s = score(s, at(s, first.id), 'blue');
  assert.equal(sourceEntry(at(s, a.id), 'blue').kind, 'swiss');
  const done = adjust(s, { op: 'withdraw-team', teamId: other.blueTeamId, reason: '测试' });
  assert.notEqual(at(done, a.id).tournament!.state, 'waiting');
  assert.deepEqual(arrange(done, { op: 'undo' }).schedule, s.schedule);
});
