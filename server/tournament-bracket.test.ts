import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Match, Team } from '../shared/types';
import type { TournamentConfig, TournamentFormat } from '../shared/tournament-types';
import { buildTournament } from '../shared/tournaments';
import { bracketLayout, bracketPath, bracketSize as size, emptyMatches } from '../shared/tournament-bracket';
import { advancement, dayKey, legalScores, matchDays, openingDay, tournamentFocus } from '../shared/tournament-focus';
import { applyAction, createSeed } from './state';

const teams = (n: number): Team[] => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, name: `队 ${i}`, tag: `T${i}`, color: '#123456', players: [] }));
const config = (format: TournamentFormat, n: number, patch: Partial<TournamentConfig> = {}): TournamentConfig => ({ name: '赛', format, teamIds: teams(n).map(t => t.id), bestOf: 'BO3', finalBestOf: 'BO5', startAt: '2026-10-22T10:00:00+08:00', intervalMinutes: 60, legs: 1, groupCount: 2, advancePerGroup: 2, swissRounds: 3, grandFinalReset: true, ...patch });
const build = (format: TournamentFormat, n: number, patch?: Partial<TournamentConfig>) => buildTournament('e', config(format, n, patch), teams(n));

for (const format of ['single-elimination', 'double-elimination', 'groups-knockout'] as const) test(`${format}: cards never overlap and every line moves right between the cards it joins`, () => {
  for (const n of [2, 3, 4, 5, 6, 7, 8, 9, 13, 16, 23, 31, 32, 33, 64]) {
    if (format === 'groups-knockout' && n < 4) continue;
    const { matches } = build(format, n), layout = bracketLayout(matches), at = new Map(layout.nodes.map(node => [node.matchId, node]));
    if (format === 'single-elimination') assert.equal(layout.nodes.length, n - 1);
    if (format === 'double-elimination') assert.equal(layout.nodes.length, n * 2 - 1, `${n} teams`);
    for (const a of layout.nodes) {
      assert.ok(a.x >= 0 && a.y >= 0 && a.x + size.width <= layout.width && a.y + size.height <= layout.height + .01, `${format}/${n}: outside`);
      for (const b of layout.nodes) if (a !== b) assert.ok(a.x + size.width <= b.x || b.x + size.width <= a.x || a.y + size.height <= b.y || b.y + size.height <= a.y, `${format}/${n}: ${a.matchId} covers ${b.matchId}`);
    }
    for (const link of layout.links) {
      const from = at.get(link.from)!, to = at.get(link.to)!;
      assert.ok(from.column < to.column, `${format}/${n}: ${link.from} → ${link.to} runs backwards`);
      assert.deepEqual(link.points[0], [from.x + size.width, from.y + size.height / 2]);
      assert.equal(link.points.at(-1)![0], to.x);
      if (link.kind === 'winner') for (let i = 1; i < link.points.length; i++) for (const card of layout.nodes) {
        const [[x1, y1], [x2, y2]] = [link.points[i - 1], link.points[i]];
        const hit = Math.max(x1, x2) > card.x && Math.min(x1, x2) < card.x + size.width && Math.max(y1, y2) > card.y && Math.min(y1, y2) < card.y + size.height;
        assert.ok(!hit, `${format}/${n}: line ${link.from} → ${link.to} crosses ${card.matchId}`);
      }
    }
    // Everyone but the champion's last match leads somewhere.
    const last = layout.nodes.reduce((a, b) => b.column > a.column ? b : a);
    for (const node of layout.nodes) if (node !== last) assert.ok(layout.links.some(l => l.from === node.matchId && l.kind === 'winner'), `${format}/${n}: ${node.matchId} leads nowhere`);
  }
});
test('only a match that can never be played is left out of the bracket', () => {
  const { matches } = build('double-elimination', 5), empty = emptyMatches(matches);
  let s = createSeed(); s.teams = teams(5); s.match.blueTeamId = 't0'; s.match.redTeamId = 't1';
  s = applyAction(s, { type: 'create-tournament', config: config('double-elimination', 5) });
  for (let m; (m = s.schedule.find(m => m.tournament!.state === 'ready'));) s = applyAction(s, { type: 'set-tournament-result', matchId: m.id, blueScore: m.tournament!.stage === 'final' ? 0 : 3 - (m.format === 'BO3' ? 1 : 0), redScore: m.tournament!.stage === 'final' ? 3 : 0, reason: '核对' });
  assert.deepEqual(s.schedule.map((m, i) => m.tournament!.state === 'complete' ? -1 : i).filter(i => i >= 0), matches.flatMap((m, i) => empty.has(m.id) ? [i] : []));
});
test('the path of a match covers its way in and its way out, and nothing beside them', () => {
  const { matches } = build('single-elimination', 8), layout = bracketLayout(matches);
  assert.deepEqual([...bracketPath(layout, matches[4].id)].sort(), [matches[0], matches[1], matches[4], matches[6]].map(m => m.id).sort());
});
test('a manual source moves the line and keeps every card in place', () => {
  const { matches } = build('single-elimination', 8), before = bracketLayout(matches);
  const changed: Match[] = structuredClone(matches);
  changed[4].tournament!.override = { blue: { kind: 'winner', matchId: changed[2].id } };
  const after = bracketLayout(changed);
  assert.deepEqual(after.nodes, before.nodes);
  assert.ok(after.links.some(l => l.from === changed[2].id && l.to === changed[4].id));
  assert.ok(!after.links.some(l => l.from === changed[0].id));
});
test('advancement looks through byes and names both destinations', () => {
  const eight = build('double-elimination', 8).matches, first = advancement(eight, eight[0]);
  assert.equal(first.winner!.tournament!.stage, 'upper'); assert.equal(first.loser!.tournament!.stage, 'lower');
  const five = build('double-elimination', 5).matches, empty = emptyMatches(five);
  for (const m of five) if (!empty.has(m.id)) for (const target of Object.values(advancement(five, m))) assert.ok(!empty.has(target!.id));
});
test('legal scores cover each series exactly', () => {
  assert.deepEqual(legalScores('BO1'), { blue: [[1, 0]], red: [[0, 1]] });
  assert.deepEqual(legalScores('BO3'), { blue: [[2, 0], [2, 1]], red: [[1, 2], [0, 2]] });
  assert.equal(legalScores('BO7').blue.length, 4);
});
test('days follow the evening they started in, and the list opens where work remains', () => {
  const schedule = { dayStart: '18:00', dayEnd: '02:00', utcOffset: 480, venues: ['A'], minutes: { BO1: 60, BO3: 150, BO5: 240, BO7: 330 }, restMinutes: 0 };
  const { tournament, matches } = build('round-robin', 4); tournament.config.schedule = schedule;
  assert.equal(dayKey(tournament, '2026-10-22T16:30:00Z'), '2026-10-22');
  assert.equal(dayKey(tournament, '2026-10-22T10:00:00Z'), '2026-10-22');
  matches.forEach((m, i) => { m.scheduledAt = new Date(Date.parse('2026-10-22T10:00:00Z') + (i % 3 * 3.5 + Math.floor(i / 3) * 24) * 3600e3).toISOString(); });
  const days = matchDays(tournament, matches);
  assert.deepEqual(days.map(d => [d.key, d.matches.length]), [['2026-10-22', 3], ['2026-10-23', 3]]);
  matches.slice(0, 3).forEach(m => { m.tournament!.state = 'complete'; });
  const later = matchDays(tournament, matches);
  assert.equal(openingDay(tournament, later, Date.parse('2026-10-22T11:00:00Z')), '2026-10-23');
  assert.equal(openingDay(tournament, later, Date.parse('2026-12-01T00:00:00Z')), '2026-10-23');
});
test('now and next: loaded match first, then one ready match per stage in time order', () => {
  let s = createSeed(); s.teams = teams(8); s.match.blueTeamId = 't0'; s.match.redTeamId = 't1';
  s = applyAction(s, { type: 'create-tournament', config: config('single-elimination', 8) });
  s.schedule.slice(0, 4).forEach((m, i) => { m.tournament!.venue = i === 3 ? '副台' : '主台'; });
  s = applyAction(s, { type: 'load-match', matchId: s.schedule[0].id });
  const focus = tournamentFocus(s, s.schedule, 2);
  assert.deepEqual(focus.current.map(m => m.id), [s.schedule[0].id]);
  assert.deepEqual(focus.next.map(m => m.id), [s.schedule[1].id, s.schedule[3].id]);
});
