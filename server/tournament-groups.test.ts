import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completeTournament, fixture, play } from './tournament-fixture.test';
import { applyAction, normalizeSavedState, ValidationError } from './state';
import { drawChanged } from '../shared/tournament-edit';
import { buildTournament } from '../shared/tournaments';
import { defaultSchedule } from '../shared/tournament-schedule';
import type { BroadcastState } from '../shared/types';
import type { Tournament } from '../shared/tournament-types';

for (const size of [4, 5, 7, 8, 13, 16, 31, 64]) {
  test(`groups-knockout: complete ${size} teams, no self matches, survives reload`, () => completeTournament('groups-knockout', size));
}

function changeGroups(s: BroadcastState, groups: Tournament['groups']) {
  return applyAction(s, { type: 'arrange-tournament', tournamentId: s.tournaments![0].id, command: { op: 'groups', groups } });
}

test('two-team exchange preserves unrelated rows byte for byte, including a played fixture', () => {
  let s = fixture('groups-knockout', 12, { groupCount: 3, legs: 2 });
  const groups = structuredClone(s.tournaments![0].groups);
  const [a,b] = groups.map(g => g.teamIds);
  const moved = [a[0],b[0]];
  [a[0],b[0]] = [b[0],a[0]];
  const touched = (m: BroadcastState['schedule'][number]) => [m.blueTeamId,m.redTeamId].some(id => moved.includes(id));
  const blocked = play(s,s.schedule.find(touched)!.id);
  assert.throws(() => changeGroups(blocked, groups), /队伍.*第.*轮/);
  s = play(s,s.schedule.find(m => !touched(m))!.id);
  const next = changeGroups(s, groups);
  assert.deepEqual(next.tournaments![0].groups, groups);
  for (const [i,m] of s.schedule.entries()) {
    const after = next.schedule[i];
    if (!touched(m)) assert.equal(JSON.stringify(after), JSON.stringify(m));
    assert.equal(after.id, m.id);
    assert.equal(after.scheduledAt, m.scheduledAt);
    assert.equal(after.tournament!.round, m.tournament!.round);
    if (m.tournament!.stage === 'group') assert.ok(next.schedule.some(row => row.blueTeamId === after.redTeamId && row.redTeamId === after.blueTeamId));
  }
  const t = next.tournaments![0];
  assert.deepEqual(buildTournament('copy', t.config, next.teams).tournament.groups, groups);
  const edited = applyAction(next, { type: 'update-tournament', tournamentId: t.id, config: { ...t.config, name: '新赛季', bestOf: 'BO7' } });
  assert.ok(edited.schedule.every(m => m.title.startsWith('新赛季')));
  assert.equal(edited.schedule.find(m => m.status === 'scheduled' && m.tournament?.stage === 'group')!.format,'BO7');
});

test('uneven groups reserve fresh IDs through shrink, reload, grow and undo', () => {
  const s = fixture('groups-knockout', 8, { schedule: defaultSchedule(480) });
  const original = s.tournaments![0].groups, groups = structuredClone(original);
  groups[0].teamIds.push(groups[1].teamIds.pop()!);
  const moved = changeGroups(s, groups);
  const firstIds = new Set(s.schedule.map(m => m.id));
  const added = moved.schedule.filter(m => !firstIds.has(m.id));
  assert.equal(added.length,4);
  assert.ok(added.every(m => m.tournament!.venue === '主舞台'));
  const oldIds = new Set([...firstIds,...added.map(m => m.id)]);
  const retained = new Set(moved.schedule.map(m => m.id));
  const restored = normalizeSavedState(JSON.parse(JSON.stringify(moved)));
  const back = changeGroups(restored, original);
  for (const m of back.schedule) if (!retained.has(m.id)) assert.ok(!oldIds.has(m.id));
  const t = back.tournaments![0];
  const updated = applyAction(back, { type: 'update-tournament', tournamentId: t.id, config: { ...t.config, name: '决胜季', bestOf: 'BO1' } });
  assert.ok(updated.schedule.every(m => m.title.startsWith('决胜季')));
  const undone = applyAction(restored, { type: 'arrange-tournament', tournamentId: t.id, command: { op: 'undo' } });
  assert.deepEqual(undone.schedule,s.schedule);
  const again = changeGroups(undone,groups);
  assert.ok(again.schedule.filter(m => !firstIds.has(m.id)).every(m => !oldIds.has(m.id)));
});

test('explicit snake grouping is equivalent, invalid groups fail before a draw', () => {
  const s = fixture('groups-knockout', 7), config = s.tournaments![0].config;
  assert.equal(drawChanged(config,{ ...config, grouping:[0,1,1,0,0,1,1] }), false);
  assert.equal(drawChanged(config,{ ...config, grouping:[0,1,0,1,0,1,1] }), true);
  for (const grouping of [[0,1], [1,1,1,1,1,1,0], [0,0,1,1,2,0,1]]) {
    assert.throws(() => fixture('groups-knockout', 7, { grouping }), ValidationError);
  }
});
