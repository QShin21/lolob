import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultSchedule, planSchedule, validateSchedule, type SchedulePlan } from '../shared/tournament-schedule';
import type { BestOf, TournamentSchedule } from '../shared/tournament-types';
import type { Match } from '../shared/types';
import { fixture, play } from './tournament-fixture.test';
import { applyAction } from './state';

const from = '2026-11-01T10:00:00Z';
const rules = { ...defaultSchedule(480), dayStart: '18:00', dayEnd: '02:00', restMinutes: 15 };
const minute = 60000;

function verify(matches: Match[], plan: SchedulePlan, schedule: TournamentSchedule) {
  const byId = new Map(matches.map(m => [m.id, m]));
  const slots = new Map(plan.slots.map(s => [s.matchId, s]));
  assert.equal(slots.size, matches.filter(m => m.status === 'scheduled').length);
  const teams = new Map<string, number>(), venues = new Map<string, number>();
  const days = new Map<string, { first: string; last: string; matches: number }>();
  const rest = schedule.restMinutes * minute;
  function priorEnd(m: Match): number {
    const meta = m.tournament!;
    let end = -Infinity;
    const include = (source: Match) => {
      const slot = slots.get(source.id);
      end = Math.max(end, slot ? Date.parse(slot.endsAt) + rest : priorEnd(source));
    };
    for (const entry of [meta.blue, meta.red]) {
      if ('matchId' in entry) include(byId.get(entry.matchId)!);
      if (entry.kind === 'rank') matches.filter(row => row.tournament!.group === entry.group).forEach(include);
    }
    if (meta.resetOf) include(byId.get(meta.resetOf)!);
    if (meta.stage === 'swiss') matches.filter(row => row.tournament!.stage === 'swiss' && row.tournament!.round === meta.round - 1).forEach(include);
    return end;
  }
  for (const slot of plan.slots) {
    const m = byId.get(slot.matchId)!;
    const start = Date.parse(slot.scheduledAt), end = Date.parse(slot.endsAt);
    assert.equal(end - start, schedule.minutes[m.format as BestOf] * minute);
    assert.ok(start >= Date.parse(from) && start >= priorEnd(m), m.title);
    assert.ok(schedule.venues.includes(slot.venue));
    assert.ok(start >= (venues.get(slot.venue) ?? 0));
    venues.set(slot.venue, end);
    for (const id of [m.blueTeamId, m.redTeamId].filter(Boolean)) {
      assert.ok(start >= (teams.get(id) ?? 0));
      teams.set(id, end + rest);
    }
    const local = new Date(start + 480 * minute);
    const hour = local.getUTCHours();
    assert.ok(hour >= 18 || hour < 2);
    if (hour < 2) local.setUTCDate(local.getUTCDate() - 1);
    const date = local.toISOString().slice(0, 10);
    assert.ok(end <= Date.parse(date + 'T18:00:00+08:00') + 480 * minute);
    const day = days.get(date) ?? { first: slot.scheduledAt, last: slot.endsAt, matches: 0 };
    day.matches++;
    if (slot.endsAt > day.last) day.last = slot.endsAt;
    days.set(date, day);
  }
  assert.deepEqual(plan.days, [...days].map(([date, info]) => ({ date, ...info })));
}

for (const format of ['single-elimination','double-elimination','round-robin','groups-knockout','swiss'] as const) {
  test(format + ' dependencies, breaks, venue occupancy and overnight windows', () => {
    for (const n of [2,3,7,16,31,64]) {
      if (format === 'groups-knockout' && n < 4) {
        assert.throws(() => fixture(format, n), /两组/);
        continue;
      }
      const s = fixture(format, n), t = s.tournaments![0];
      const before = JSON.stringify(s.schedule);
      for (const count of [1,2,4]) {
        const venues = Array.from({length: count}, (_, i) => '台' + i);
        const schedule = { ...rules, venues };
        const start = performance.now();
        const plan = planSchedule(t, s.schedule, { from, schedule });
        const elapsed = performance.now() - start;
        if (count === 4 && n === 64 && format === 'round-robin') {
          assert.equal(plan.slots.length, 2016);
          assert.ok(elapsed < 300, `2016 matches took ${elapsed} ms`);
          assert.deepEqual(plan.slots.slice(0,4).map(slot => [slot.venue, Date.parse(slot.scheduledAt)]), venues.map(v => [v, Date.parse(from)]));
        }
        verify(s.schedule, plan, schedule);
      }
      assert.equal(JSON.stringify(s.schedule), before);
    }
  });
}

test('schedule validation, all-day and oversized matches, deterministic plans', () => {
  for (const patch of [{ dayStart: '24:00' }, { dayEnd: '1:00' }, { utcOffset: 841 }, { utcOffset: 0.5 }, { venues: [] }, { venues: [' ', 'A'] },
    { venues: ['A', ' A '] }, { venues: ['x'.repeat(81)] }, { restMinutes: 1441 }, { minutes: { ...rules.minutes, BO7: 9 } }]) {
    assert.throws(() => validateSchedule({ ...rules, ...patch }));
  }
  const s = fixture('round-robin', 4), t = s.tournaments![0];
  assert.throws(() => planSchedule(t, s.schedule, { from }));
  const schedule = { ...rules, dayEnd: '19:00' };
  const plan = planSchedule(t, s.schedule, { from, schedule });
  assert.ok(plan.slots.every(slot => slot.late && slot.scheduledAt.endsWith('T10:00:00.000Z')));
  assert.deepEqual(plan, planSchedule(t, s.schedule, { from, schedule }));
  const midnight = planSchedule(t, s.schedule, { from: '2026-11-01T16:30:00Z', schedule: { ...rules, dayEnd: '18:00' } });
  assert.equal(midnight.days[0].date, '2026-11-01');
  assert.equal(midnight.days[0].first, '2026-11-01T16:30:00.000Z');
});

test('fixed reservations block both venue and teams including breaks before and after a match', () => {
  const s = fixture('round-robin', 4), t = s.tournaments![0];
  const [fixed, other, shared] = s.schedule;
  fixed.scheduledAt = '2026-11-01T12:35:00Z';
  fixed.tournament!.venue = '甲';
  const plan = planSchedule(t, [fixed, other, shared], { from, schedule: { ...rules, venues: ['甲','乙'] }, matchIds: new Set([shared.id, other.id]) });
  assert.equal(plan.slots[0].matchId, other.id);
  assert.equal(plan.slots[0].venue, '甲');
  assert.equal(plan.slots[1].scheduledAt, '2026-11-01T15:20:00.000Z');
});

test('reflow respects locked sources, custom rules and times are saved separately', () => {
  let s = fixture('single-elimination', 4, { schedule: { ...rules, venues: ['甲', '乙'] }, startAt: from, finalBestOf: 'BO3' });
  const t = s.tournaments![0], first = s.schedule[0];
  assert.equal(s.schedule[1].scheduledAt, first.scheduledAt);
  assert.equal(s.schedule[1].tournament!.venue, '乙');
  const update = { type: 'update-tournament', tournamentId: t.id };
  s = applyAction(s, { ...update, config: { ...t.config, schedule: rules, startAt: '2026-09-28T00:00:00Z' } });
  assert.equal(s.schedule[0].scheduledAt, first.scheduledAt);
  s = play(s, first.id);
  const saved = JSON.stringify(s);
  for (const id of [first.id, 'another-event']) assert.throws(() => applyAction(s, { ...update, reflow: { from, matchIds: [id] } }));
  assert.equal(JSON.stringify(s), saved);
  const after = applyAction(s, { ...update, reflow: { from, schedule: { ...rules, venues: ['甲'] } } });
  assert.deepEqual(after.schedule[0], s.schedule[0]);
  assert.equal(after.schedule[1].scheduledAt, '2026-11-01T12:30:00.000Z');
  assert.equal(after.schedule[2].scheduledAt, '2026-11-01T15:15:00.000Z');
  assert.match(after.tournaments![0].edits!.at(-1)!.summary, /2 场/);
});

test('an override replaces the draw dependency and byes forward its finish time', () => {
  const s = fixture('single-elimination',8,{bestOf:'BO1',finalBestOf:'BO1'});
  const t = s.tournaments![0], [,,c,,left,,final] = s.schedule;
  const run = (id: string, command: object) => applyAction(s,{type:'arrange-tournament',tournamentId:t.id,command:{op:'pair',matchId:id,...command}});
  const changed = run(left.id,{blue:{kind:'winner',matchId:c.id},red:{kind:'bye'}});
  for (const m of changed.schedule) m.scheduledAt = from;
  changed.schedule[0].scheduledAt = '2026-11-05T10:00:00Z';
  const plan = planSchedule(changed.tournaments![0],changed.schedule,{from,schedule:{...rules,venues:['甲','乙','丙']},matchIds:new Set([left.id])});
  assert.equal(plan.slots[0].scheduledAt,'2026-11-01T11:15:00.000Z');
  const bye = changed.schedule[4];
  bye.tournament!.state='bye';
  bye.status='finished';
  changed.schedule[2].scheduledAt='2026-11-02T10:00:00Z';
  const result = planSchedule(t,changed.schedule,{from,schedule:rules,matchIds:new Set([final.id])});
  assert.equal(result.slots[0].scheduledAt,'2026-11-02T11:15:00.000Z');
});
