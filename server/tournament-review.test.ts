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
