import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAction, normalizeSavedState, ValidationError } from './state';
import { fixture, play } from './tournament-fixture.test';
import { advanceTournaments, tournamentStandings } from '../shared/tournaments';
import { arrangementWarnings, currentTeamIds, previewArrangement, sourceEntry } from '../shared/tournament-arrange';
import { protectedMatchIds } from '../shared/tournament-edit';
import { tournamentReport, tournamentCsv } from '../shared/tournament-report';
import type { AdjustCommand, ArrangeCommand } from '../shared/tournament-types';
import type { BroadcastState } from '../shared/types';
import { ControlSeats } from './control-seats';
import { defaultSchedule } from '../shared/tournament-schedule';

const event = (s: BroadcastState) => s.tournaments![0];
const team = (teamId: string) => ({ kind: 'team' as const, teamId });
const reason = '裁判确认';
const arrange = (s: BroadcastState, command: ArrangeCommand) => applyAction(s, { type: 'arrange-tournament', tournamentId: event(s).id, command });
const adjust = (s: BroadcastState, command: AdjustCommand) => applyAction(s, { type: 'adjust-tournament', tournamentId: event(s).id, command });
const extra = (s: BroadcastState, counts = false): ArrangeCommand => ({
  op: 'add-match', blue: team(s.teams[0].id), red: team(s.teams[1].id), format: 'BO1', label: '挑战赛',
  scheduledAt: s.schedule[0].scheduledAt, reason, counts,
});
function finish(s: BroadcastState) {
  for (let i = 0; i < s.schedule.length && event(s).status !== 'finished'; i++) {
    const ready = s.schedule.find(m => m.tournament!.state === 'ready');
    assert.ok(ready, event(s).config.format);
    assert.notEqual(ready.blueTeamId, ready.redTeamId);
    s = play(s, ready.id);
  }
  assert.equal(event(s).status, 'finished');
  assert.ok(event(s).championTeamId);
  const copy = JSON.parse(JSON.stringify(s));
  const restored = normalizeSavedState(structuredClone(copy));
  assert.deepEqual(restored.schedule, copy.schedule);
  assert.deepEqual(restored.tournaments, copy.tournaments);
  assert.equal(advanceTournaments(restored, true), false);
  return restored;
}
function swapGroups(s: BroadcastState) {
  const groups = structuredClone(event(s).groups);
  const [a,b] = groups.map(g => g.teamIds);
  [a[0],b[0]] = [b[0],a[0]];
  return arrange(s, { op: 'groups', groups });
}
function addReserve(s: BroadcastState, id = 'reserve') {
  s.teams.push({ ...s.teams[0], id, name: '替补' + id });
}

for (const format of ['single-elimination','double-elimination','round-robin','groups-knockout','swiss'] as const) {
  test(format + ' each arrangement and adjustment survives completion and reload', () => {
    const s = fixture(format, 7, { advancePerGroup: 1 });
    addReserve(s);
    const m = s.schedule.find(m => m.tournament!.state === 'ready')!;
    const matchId = m.id, teamId = m.blueTeamId;
    const paired = arrange(s, { op: 'pair', matchId, blue: team(m.redTeamId), red: team(m.blueTeamId) });
    assert.equal(paired.schedule.find(row => row.id === matchId)!.blueTeamId, m.redTeamId);
    finish(paired);
    finish(arrange(paired, { op: 'restore', matchIds: [matchId] }));
    finish(arrange(paired, { op: 'undo' }));
    const added = arrange(s, extra(s));
    finish(added);
    finish(arrange(added, { op: 'remove-match', matchId: added.schedule.at(-1)!.id }));
    finish(adjust(s, { op: 'replace-team', teamId, withTeamId: 'reserve', reason }));
    const withdrawn = adjust(s, { op: 'withdraw-team', teamId, reason });
    finish(withdrawn);
    finish(adjust(withdrawn, { op: 'reinstate-team', teamId, reason }));
    const inGroup = format === 'groups-knockout';
    if (inGroup) finish(swapGroups(s));
    else assert.throws(() => arrange(s, { op: 'groups', groups: [] }), ValidationError);
    const points = { op: 'points', teamId, points: 1, reason } as const;
    const rank = { op: 'rank', group: m.tournament!.group, teamIds: [m.redTeamId, teamId], reason } as const;
    if (inGroup || format === 'round-robin' || format === 'swiss') {
      const adjusted = adjust(s, points);
      finish(adjusted);
      finish(adjust(adjusted, { op: 'remove-points', id: event(adjusted).adjustments!.points![0].id }));
      const ranked = adjust(s, { ...rank, teamIds: [...rank.teamIds] });
      finish(ranked);
      finish(adjust(ranked, { op: 'clear-rank', id: event(ranked).adjustments!.ranks![0].id }));
    } else {
      assert.throws(() => adjust(s, points), ValidationError);
      assert.throws(() => adjust(s, { ...rank, teamIds: [...rank.teamIds] }), ValidationError);
    }
  });
}

test('extras never take the final, displace Swiss slots or block completion unless counting', () => {
  let s = fixture('single-elimination', 3);
  assert.throws(() => arrange(s, extra(s, true)), ValidationError);
  s = arrange(s, extra(s));
  const finished = finish(s);
  const champion = event(finished).championTeamId;
  const after = play(finished, finished.schedule.at(-1)!.id, true);
  assert.notEqual(champion, after.schedule.at(-1)!.redTeamId);
  assert.equal(event(after).championTeamId, champion);
  const swiss = fixture('swiss', 5, { swissRounds: 2 });
  const withExtra = arrange(swiss, extra(swiss));
  withExtra.schedule.unshift(withExtra.schedule.pop()!);
  for (const m of withExtra.schedule.filter(m => m.tournament!.round === 1)) m.tournament!.pairingWarning = '过期';
  advanceTournaments(withExtra, true);
  assert.deepEqual(withExtra.schedule.slice(1), swiss.schedule);
  const last = finish(arrange(swiss, extra(swiss)));
  assert.equal(last.schedule.at(-1)!.tournament!.state, 'ready');
  let counting = arrange(swiss, extra(swiss, true));
  for (let i = 0; i < 4; i++) counting = play(counting, counting.schedule.find(m => m.tournament!.state === 'ready')!.id);
  assert.notEqual(event(counting).status, 'finished');
  const scored = finish(counting);
  assert.equal(tournamentStandings(event(scored), scored.schedule).reduce((n, r) => n + r.played, 0), 10);
});

test('group placement waits for the group scoring extra only', () => {
  let s = fixture('groups-knockout', 4, { advancePerGroup: 1 });
  assert.throws(() => arrange(s, extra(s, true)), ValidationError);
  const add = extra(s, true) as Extract<ArrangeCommand,{op:'add-match'}>;
  s = arrange(s, { ...add, group: 'A', red: team(event(s).groups[0].teamIds[1]) });
  for (const row of s.schedule.slice(0,2)) s = play(s, row.id);
  assert.equal(s.schedule[2].blueTeamId, '');
  s = play(s, s.schedule.at(-1)!.id);
  assert.equal(s.schedule[2].tournament!.state, 'ready');
  assert.equal(tournamentStandings(event(s), s.schedule, 'A')[0].points, 6);
});

test('automatic walkovers are reversible and real results take precedence', () => {
  const original = fixture('round-robin', 5);
  const m = original.schedule[0], teamId = m.blueTeamId;
  const s = adjust(original, { op: 'withdraw-team', teamId, reason });
  assert.equal(s.schedule[0].tournament!.walkoverTeamId, teamId);
  assert.equal(s.schedule[0].redScore, 2);
  assert.ok(!protectedMatchIds(s, event(s)).has(m.id));
  assert.deepEqual(adjust(s, { op: 'reinstate-team', teamId, reason }).schedule, original.schedule);
  const both = adjust(s, { op: 'withdraw-team', teamId: m.redTeamId, reason });
  assert.equal(both.schedule[0].tournament!.state, 'skipped');
  assert.equal(both.schedule[0].tournament!.winnerTeamId, undefined);
  const recorded = applyAction(s, { type: 'set-tournament-result', matchId: m.id, blueScore: 2, redScore: 1 });
  assert.equal(recorded.schedule[0].tournament!.manualResult?.reason, '现场录入');
  assert.equal(recorded.schedule[0].tournament!.winnerTeamId, teamId);
  assert.throws(() => arrange(recorded, { op: 'undo' }), /已载入或记录/);
  assert.throws(() => applyAction(recorded, { type: 'set-tournament-result', matchId: m.id, blueScore: 2, redScore: 0 }), /原因/);
  assert.throws(() => applyAction(original, { type: 'set-tournament-result', matchId: m.id, forfeit: 'red' }), /原因/);
  const forfeited = applyAction(s, { type: 'set-tournament-result', matchId: m.id, forfeit: 'red', blueScore: 0, redScore: 9, reason });
  assert.deepEqual([forfeited.schedule[0].blueScore, forfeited.schedule[0].redScore, forfeited.schedule[0].tournament!.manualResult?.forfeit], [2,0,'red']);
  const csv = tournamentCsv(forfeited, event(forfeited));
  for (const label of ['退赛判负','弃权判负','人工加减分','人工调整记录',reason]) assert.ok(csv.includes(label));
});

test('repeated replacements merge records and retain the exact old fixture', () => {
  const s = fixture('round-robin', 4);
  addReserve(s); addReserve(s, 'next');
  const m = s.schedule[0], teamId = m.blueTeamId;
  const played = play(s, m.id);
  const first = adjust(played, { op: 'replace-team', teamId, withTeamId: 'reserve', reason });
  const next = adjust(first, { op: 'replace-team', teamId: 'reserve', withTeamId: 'next', reason });
  assert.deepEqual(next.schedule[0], played.schedule[0]);
  assert.deepEqual(event(next).config.teamIds, event(s).config.teamIds);
  assert.ok(currentTeamIds(event(next)).includes('next'));
  assert.equal(next.schedule.filter(m => [m.blueTeamId,m.redTeamId].includes('next')).length, 2);
  const report = tournamentReport(next, event(next));
  assert.equal(report.teams.length, 4);
  assert.equal(report.formerTeams.length, 2);
  assert.equal(report.standings.find(r => r.teamId === 'next')?.points, 3);
  assert.equal(report.standings.find(r => r.teamId === m.redTeamId)?.buchholz, 3);
  assert.throws(() => applyAction(next, { type: 'set-teams', teams: next.teams.filter(t => t.id !== 'reserve') }), /正在用于/);
  assert.throws(() => adjust(next, { op: 'replace-team', teamId: 'next', withTeamId: teamId, reason }), ValidationError);
  finish(next);
});

test('Swiss freezes generated rounds, keeps manual rounds and rejects locked restores', () => {
  let s = fixture('swiss', 7);
  for (const m of s.schedule.slice(0,3)) s = play(s,m.id);
  const m = s.schedule[4];
  s = arrange(s, { op: 'pair', matchId: m.id, blue: team(s.schedule[5].blueTeamId), exchange: true });
  assert.ok(s.schedule.slice(4,8).every(m => m.tournament!.override && !m.tournament!.override.pinned));
  const original = s.schedule.slice(4,8).map(m => [m.blueTeamId, m.redTeamId]);
  s = play(s,m.id);
  assert.throws(() => arrange(s, { op: 'restore', matchIds: [s.schedule[5].id] }), ValidationError);
  s = adjust(s, { op: 'points', teamId: s.teams[0].id, points: -50, reason });
  assert.ok(s.schedule.slice(0,4).every(m => m.tournament!.override?.pinned));
  assert.ok(s.schedule.slice(4,8).every(m => !m.tournament!.override?.pinned));
  s = play(s,s.schedule[0].id,true);
  assert.deepEqual(s.schedule.slice(4,8).map(m => [m.blueTeamId,m.redTeamId]), original);
  const teamId = s.schedule[6].blueTeamId;
  s = adjust(s, { op: 'withdraw-team', teamId, reason });
  const completed = finish(s);
  assert.ok(!completed.schedule.slice(8).some(m => [m.blueTeamId,m.redTeamId].includes(teamId)));
});

test('tie order is limited to occupied positions and ceases to apply across points', () => {
  let s = fixture('round-robin', 4);
  const [a,b,c,d] = event(s).config.teamIds;
  s = adjust(s, { op: 'rank', teamIds: [c,a], reason });
  const order = () => tournamentStandings(event(s), s.schedule).map(r => r.teamId);
  assert.deepEqual(order(), [c,b,a,d]);
  s = adjust(s, { op: 'points', teamId: a, points: 20, reason });
  assert.deepEqual(order(), [a,b,c,d]);
  s = adjust(s, { op: 'points', teamId: a, points: -1, reason });
  assert.equal(tournamentStandings(event(s), s.schedule)[0].adjustment, 19);
  assert.equal(event(finish(s)).championTeamId, a);
});

test('permission checks use the stored undo category, never the client actor', () => {
  const seats = new ControlSeats();
  const main = seats.issue({ role: 'director' }, true);
  const data = seats.issue({ role: 'data' }, true);
  for (const role of ['readonly','subtitle','replay']) {
    const { token } = seats.issue({ role }, true);
    for (const type of ['arrange-tournament','adjust-tournament','update-tournament']) assert.throws(() => seats.authorize(token,type), ValidationError);
  }
  for (const type of ['adjust-tournament','set-tournament-result']) {
    assert.throws(() => seats.authorize(data.token,type), ValidationError);
    assert.throws(() => seats.authorize(seats.issue({ role: 'director' }, true).token,type), ValidationError);
    seats.authorize(main.token,type);
  }
  let s = fixture('swiss', 5);
  const version = s.production!.configVersion;
  const program = structuredClone(s.production!.program);
  s = applyAction(s, { type: 'adjust-tournament', tournamentId: event(s).id, actor: '伪造', command: { op: 'points', teamId: s.teams[0].id, points: 2, reason } }, undefined, '甲席');
  assert.equal(event(s).edits![0].actor, '甲席');
  s = applyAction(s, { type: 'update-tournament', tournamentId: event(s).id, reflow: { from: event(s).config.startAt, schedule: defaultSchedule(480) } });
  assert.throws(() => seats.authorize(data.token,'arrange-tournament',{op:'undo'},event(s)), ValidationError);
  seats.authorize(main.token,'arrange-tournament',{op:'undo'},event(s));
  s = arrange(s, extra(s));
  seats.authorize(data.token,'arrange-tournament',{op:'undo'},event(s));
  assert.equal(s.production!.configVersion, version + 3);
  assert.deepEqual(s.production!.program, program);
});

test('frozen previews match persisted exchanges and undo preserves later scheduling edits', () => {
  const s = fixture('single-elimination', 8);
  const m = s.schedule[0], other = s.schedule[1];
  const swapped = applyAction(s, { type: 'reschedule-tournament-match', matchId: m.id, format: m.format, scheduledAt: m.scheduledAt, swapSides: true });
  const freeze = (v: unknown) => {
    if (!v || typeof v !== 'object' || Object.isFrozen(v)) return;
    Object.freeze(v);
    Object.values(v).forEach(freeze);
  };
  const command: ArrangeCommand = { op: 'pair', matchId: m.id, red: team(other.blueTeamId), exchange: true };
  freeze(swapped);
  const view = previewArrangement(swapped, { type: 'arrange-tournament', tournamentId: event(s).id, command });
  assert.ok(!view.error);
  const changed = arrange(swapped, command);
  assert.equal(view.changes.length, 2);
  for (const change of view.changes) {
    const row = changed.schedule.find(m => m.id === change.matchId)!;
    assert.deepEqual(change.after, [row.blueTeamId,row.redTeamId]);
  }
  assert.deepEqual(sourceEntry(changed.schedule[0], 'red'), team(other.blueTeamId));
  const later = { scheduledAt: '2027-02-02T00:00:00.000Z', label: '焦点战', venue: '副台', note: '延后' };
  const edited = applyAction(changed, { type: 'reschedule-tournament-match', matchId: m.id, format: 'BO1', ...later });
  const restored = arrange(normalizeSavedState(JSON.parse(JSON.stringify(edited))), { op: 'undo' });
  assert.equal(restored.schedule[0].redTeamId, m.blueTeamId);
  assert.equal(restored.schedule[0].scheduledAt, later.scheduledAt);
  assert.equal(restored.schedule[0].tournament!.venue, later.venue);
  assert.equal(restored.schedule[0].tournament!.note, later.note);
  assert.match(restored.schedule[0].title, /焦点战/);
  assert.throws(() => arrange(restored, {op:'undo'}), ValidationError);
});

test('cycles, invalid sources, locked exchanges and malformed adjustments are atomic', () => {
  const s = fixture('single-elimination', 4);
  const m = s.schedule[0], matchId = m.id, teamId = m.blueTeamId;
  const start = JSON.stringify(s);
  for (const blue of [{kind:'winner',matchId:s.schedule[2].id}, {kind:'loser',matchId}, {kind:'swiss',round:1,slot:1}, team(m.redTeamId), team('missing')]) {
    assert.throws(() => applyAction(s, {type:'arrange-tournament', tournamentId:event(s).id, command:{op:'pair',matchId,blue}}),ValidationError);
  }
  for (const reason of ['', ' ', '甲'.repeat(301)]) assert.throws(() => adjust(s, { op:'withdraw-team',teamId,reason }),ValidationError);
  assert.equal(JSON.stringify(s),start);
  const loaded = applyAction(s,{type:'load-match',matchId});
  addReserve(loaded);
  assert.throws(() => adjust(loaded, { op:'withdraw-team', teamId,reason }), /载入/);
  assert.throws(() => adjust(loaded, { op:'replace-team', teamId,withTeamId:'reserve',reason }), /载入/);
  assert.throws(() => arrange(loaded,{op:'pair',matchId:s.schedule[1].id,blue:team(teamId),exchange:true}),/另一场/);
  const duplicate = arrange(s, {op:'pair',matchId,blue:team(s.schedule[1].redTeamId)});
  const kinds = arrangementWarnings(duplicate,event(s)).map(w => w.kind);
  assert.ok(kinds.includes('duplicate') && kinds.includes('idle'));
});

test('a score correction changes ordinary Swiss pairings but leaves pinned rounds intact', () => {
  let s = fixture('swiss',8);
  for (const m of s.schedule.slice(0,5)) s = play(s,m.id);
  assert.throws(() => play(s,s.schedule[0].id,true), /前序修订/);
  const adjusted = adjust(s,{ op:'points', teamId:s.teams[0].id, points:-10, reason });
  const revised = play(adjusted,s.schedule[0].id,true);
  assert.deepEqual(revised.schedule.slice(4,8).map(m => [m.blueTeamId,m.redTeamId]), s.schedule.slice(4,8).map(m => [m.blueTeamId,m.redTeamId]));
  assert.equal(advanceTournaments(revised,true),false);
  const before = JSON.stringify(revised);
  assert.throws(() => arrange(revised,{op:'undo'}), /前序修订/);
  assert.equal(JSON.stringify(revised), before);
});

test('a removed extra cannot donate its number, and restored labels and formats remain independent of defaults', () => {
  const s = fixture('single-elimination',4);
  let withExtra = arrange(s, extra(s));
  const last = withExtra.schedule.at(-1)!;
  const linked = arrange(withExtra, { op:'pair', matchId:s.schedule[0].id, blue:{ kind:'winner',matchId:last.id } });
  assert.throws(() => arrange(linked,{ op:'remove-match', matchId:last.id }), /引用/);
  const removed = arrange(withExtra,{ op:'remove-match', matchId:last.id });
  const added = arrange(normalizeSavedState(JSON.parse(JSON.stringify(removed))),extra(s));
  assert.notEqual(added.schedule.at(-1)!.id,last.id);
  withExtra = applyAction(withExtra,{type:'reschedule-tournament-match', matchId:last.id, format:last.format, scheduledAt:last.scheduledAt, label:'友谊赛'});
  const updated = applyAction(withExtra,{type:'update-tournament', tournamentId:event(s).id, config:{...event(s).config, name:'春季赛',bestOf:'BO7'}});
  assert.equal(updated.schedule.at(-1)!.title,'春季赛 · 友谊赛');
  const reset = applyAction(updated,{type:'reschedule-tournament-match', matchId:last.id, format:last.format, scheduledAt:last.scheduledAt, label:''});
  assert.equal(reset.schedule.at(-1)!.title,'春季赛 · 挑战赛');
  assert.equal(updated.schedule.at(-1)!.format,'BO1');
  const linkedResult = play(linked,last.id);
  assert.equal(linkedResult.schedule[0].blueTeamId,last.blueTeamId);
  assert.equal(advanceTournaments(linkedResult,true),false);
});

test('redraw clears overrides, extras and adjustments, keeping receipts and using fresh sources', () => {
  let s = fixture('swiss',5);
  s = adjust(s,{ op:'points', teamId:s.teams[0].id, points:3, reason });
  s = arrange(s,extra(s));
  const t=event(s);
  const next=applyAction(s,{type:'update-tournament', tournamentId:t.id, config:{...t.config,format:'double-elimination'},confirmRedraw:true});
  assert.equal(event(next).edits!.length,t.edits!.length+1);
  assert.equal(event(next).undo,undefined);
  assert.equal(event(next).adjustments,undefined);
  assert.ok(next.schedule.every(m => !m.tournament!.override && !m.tournament!.extra && !s.schedule.some(old => old.id === m.id)));
  finish(next);
});

test('warnings distinguish normal byes, Swiss rematches, parallel bookings and late finishes', () => {
  for (const format of ['single-elimination','double-elimination','round-robin','groups-knockout','swiss'] as const) {
    const normal = fixture(format,7);
    assert.deepEqual(arrangementWarnings(normal,event(normal)), []);
  }
  let s = fixture('swiss',8);
  for (const m of s.schedule.slice(0,4)) s=play(s,m.id);
  const first=s.schedule[0];
  s=arrange(s,{op:'pair',matchId:s.schedule[4].id,blue:team(first.blueTeamId),red:team(first.redTeamId)});
  assert.ok(arrangementWarnings(s,event(s)).some(w => w.kind==='rematch'));
  const overlapping = arrange(s,extra(s));
  assert.ok(arrangementWarnings(overlapping,event(overlapping)).some(w => w.kind === 'time'));
  assert.ok(!arrangementWarnings(overlapping,event(overlapping)).some(w => w.kind === 'late'));
  event(overlapping).config.schedule = { ...defaultSchedule(480), dayEnd:'10:30' };
  assert.ok(arrangementWarnings(overlapping,event(overlapping)).some(w => w.kind === 'late'));
});

test('three-way exchange keeps every team, zero-result withdrawal can be restored after clearing a score', () => {
  const s = fixture('round-robin',4);
  const [a,b] = s.schedule;
  const next = arrange(s,{ op:'pair', matchId:a.id, blue:team(a.redTeamId), red:team(b.blueTeamId), exchange:true });
  assert.equal(next.schedule[1].blueTeamId,a.blueTeamId);
  const absent = adjust(s,{ op:'withdraw-team',teamId:a.blueTeamId,reason });
  const cleared = applyAction(play(absent,a.id),{type:'clear-tournament-result',matchId:a.id,reason});
  assert.deepEqual(cleared.schedule,absent.schedule);
  assert.equal(advanceTournaments(cleared,true),false);
  const report = { tournament:event(absent), ...tournamentReport(absent,event(absent)) };
  assert.ok(event(absent).undo && !('undo' in report.tournament));
  assert.match(tournamentCsv(s,event(s)),/人工调整记录[\s\S]*时间.*席位.*内容.*原因/);
});

test('undoing a withdrawal also releases the Swiss round it caused to be drawn', () => {
  let s = fixture('swiss', 4, { swissRounds: 2 });
  const [first, second, ...later] = s.schedule.map(m => m.id);
  const { blueTeamId } = s.schedule[1];
  s = play(s, first);
  // The scored extra finishes after round 2 has been drawn in the same pass, which freezes that round.
  s = arrange(s, { ...extra(s, true), blue: team(blueTeamId), red: { kind: 'winner', matchId: second } } as ArrangeCommand);
  const before = structuredClone(s.schedule);
  s = adjust(s, { op: 'withdraw-team', teamId: blueTeamId, reason });
  assert.ok(s.schedule.filter(m => later.includes(m.id)).every(m => m.tournament!.override?.pinned));
  s = arrange(s, { op: 'undo' });
  assert.deepEqual(s.schedule.filter(m => later.includes(m.id)), before.filter(m => later.includes(m.id)));
  finish(play(s, second, true));
});

test('new teams take the seed position and the group chosen for them', () => {
  const s = fixture('single-elimination', 4), known = s.teams.map(t => t.id);
  const next = applyAction(s, { type: 'create-tournament', newTeamNames: ['青山', '流水'], config: { ...event(s).config, format: 'groups-knockout',
    teamIds: [known[0], 'new:1', known[1], 'new:0'], grouping: [0, 0, 1, 1], groupCount: 2, advancePerGroup: 1 } });
  const created = next.tournaments!.at(-1)!, name = (id: string) => next.teams.find(t => t.id === id)!.name;
  assert.deepEqual(created.config.teamIds.map(name), ['队伍 0', '流水', '队伍 1', '青山']);
  assert.deepEqual(created.groups.map(g => g.teamIds.map(name)), [['队伍 0', '流水'], ['队伍 1', '青山']]);
  assert.throws(() => applyAction(s, { type: 'create-tournament', config: { ...event(s).config, teamIds: [known[0], 'new:0'] } }), ValidationError);
});
