import assert from 'node:assert/strict';
import { advanceTournaments, winTarget } from '../shared/tournaments';
import type { TournamentConfig, TournamentFormat } from '../shared/tournament-types';
import { applyAction, createSeed, normalizeSavedState } from './state';
import type { BroadcastState } from '../shared/types';
export function fixture(format: TournamentFormat, n: number, overrides: Partial<TournamentConfig> = {}) {
  const s = createSeed();
  s.teams = Array.from({ length: n }, (_, i) => ({ id: `team-${i}`, name: `队伍 ${i}`, tag: `T${i}`, color: '#123456', players: [] }));
  s.match.blueTeamId = s.teams[0].id; s.match.redTeamId = s.teams[1].id;
  const config: TournamentConfig = { name: '完整赛事', format, teamIds: s.teams.map(t => t.id), bestOf: 'BO3', finalBestOf: 'BO5', startAt: '2026-10-22T10:00:00+08:00', intervalMinutes: 90, legs: 1, groupCount: 2, advancePerGroup: 2, swissRounds: Math.min(n - 1, 5), grandFinalReset: true, ...overrides };
  return applyAction(s, { type: 'create-tournament', config });
}
export function play(s: BroadcastState, id: string, redWins = false) {
  const m = s.schedule.find(m => m.id === id)!;
  return applyAction(s, { type: 'set-tournament-result', matchId: id, blueScore: redWins ? 0 : winTarget(m.format), redScore: redWins ? winTarget(m.format) : 0, reason: '赛果核对' });
}
export function completeTournament(format: TournamentFormat, n: number) {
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
