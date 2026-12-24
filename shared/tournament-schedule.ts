import type { Match } from './types';
import { dependencies, successors } from './tournament-sources';
import { tournamentBestOf } from './tournament-edit';
import type { BestOf, Tournament, TournamentSchedule } from './tournament-types';

export interface ScheduleSlot { matchId: string; scheduledAt: string; endsAt: string; venue: string; /** Expected to finish after the daily window. */ late?: true }
export interface SchedulePlan {
  slots: ScheduleSlot[];
  days: { /** YYYY-MM-DD in the schedule's own offset. */ date: string; matches: number; first: string; last: string }[];
}

export function defaultSchedule(utcOffset: number): TournamentSchedule {
  return { dayStart: '10:00', dayEnd: '22:00', utcOffset, venues: ['主舞台'], minutes: { BO1: 60, BO3: 150, BO5: 240, BO7: 330 }, restMinutes: 0 };
}

const minute = 60_000, day = 1440 * minute;
const wallTime = (value: string) => (Number(value.slice(0, 2)) * 60 + Number(value.slice(3))) * minute;

export function validateSchedule(schedule: TournamentSchedule): void {
  if (!schedule || ![schedule.dayStart, schedule.dayEnd].every(v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v))) throw new Error('每日开赛与结束时间请使用 HH:MM 格式');
  const integer = (v: number, min: number, max: number) => Number.isInteger(v) && v >= min && v <= max;
  if (!integer(schedule.utcOffset, -840, 840)) throw new Error('时区偏移需为 -840 至 840 的整数分钟');
  const venues = schedule.venues;
  if (!Array.isArray(venues) || !integer(venues.length, 1, 8) || venues.some(v => typeof v !== 'string' || !v.trim() || v.trim().length > 80) || new Set(venues.map(v => v.trim())).size !== venues.length) throw new Error('请设置 1–8 个名称不同的直播台，每个名称 1–80 字');
  for (const format of tournamentBestOf) if (!integer(schedule.minutes?.[format], 10, 1440)) throw new Error(`${format} 的预计时长需为 10–1440 的整数分钟`);
  if (!integer(schedule.restMinutes, 0, 1440)) throw new Error('场间休息需为 0–1440 的整数分钟');
}

export function dailyWindow(schedule: TournamentSchedule) {
  const start = wallTime(schedule.dayStart), offset = schedule.utcOffset * minute;
  const duration = (wallTime(schedule.dayEnd) - start + day) % day || day;
  const opening = (time: number) => Math.floor((time + offset - start) / day) * day + start - offset;
  const fit = (time: number, length: number) => {
    const open = opening(time);
    return time === open || time + length <= open + duration ? time : open + day;
  };
  return { duration, opening, fit, date: (time: number) => new Date(opening(time) + offset).toISOString().slice(0, 10) };
}

interface Resource {
  free: number;
  fixed: [number, number][];
}

function nextGap(resource: Resource, time: number, length: number) {
  let start = Math.max(time, resource.free);
  for (const [from, to] of resource.fixed) {
    if (from >= start + length) break;
    if (to > start) start = to;
  }
  return start;
}

export function planSchedule(event: Tournament, matches: Match[], options: { from: string; matchIds?: ReadonlySet<string>; schedule?: TournamentSchedule }): SchedulePlan {
  const schedule = options.schedule ?? event.config.schedule;
  if (!schedule) throw new Error('请先设置每日时段、直播台与预计时长');
  validateSchedule(schedule);
  const from = typeof options.from === 'string' ? Date.parse(options.from) : NaN;
  if (!Number.isFinite(from)) throw new Error('请设置有效的排期起始时间');
  const window = dailyWindow(schedule), rest = schedule.restMinutes * minute;
  const venues = schedule.venues.map(v => v.trim());
  const rows = matches.filter(m => m.tournament?.tournamentId === event.id);
  const { parents, children } = dependencies(rows), current = successors(event);
  const resources = new Map<string, Resource>();
  function resource(key: string) {
    if (!resources.has(key)) resources.set(key, { free: from, fixed: [] });
    return resources.get(key)!;
  }
  const stages = venues.map(v => resource('venue:' + v));
  const jobs = rows.map(m => {
    const meta = m.tournament!;
    const empty = meta.state === 'bye' || meta.state === 'skipped';
    const move = !empty && m.status === 'scheduled' && meta.state !== 'complete' && (!options.matchIds || options.matchIds.has(m.id));
    const length = schedule.minutes[m.format as BestOf] * minute;
    const teams = [m.blueTeamId, m.redTeamId].filter(Boolean).map(id => resource('team:' + current(id)));
    const start = Date.parse(m.scheduledAt);
    if (!empty && !move) {
      const venue = meta.venue?.trim() || venues[0];
      resource('venue:' + venue).fixed.push([start, start + length]);
      for (const team of teams) team.fixed.push([start - rest, start + length + rest]);
    }
    return { m, meta, move, empty, length, teams, earliest: from, remaining: parents.get(m)!.size, start };
  });
  for (const r of resources.values()) r.fixed.sort((a, b) => a[0] - b[0]);
  type Job = typeof jobs[number];
  const byMatch = new Map(jobs.map(j => [j.m, j]));
  const ready: Job[] = [];
  const compare = (a: Job, b: Job) => a.meta.round - b.meta.round || a.meta.order - b.meta.order;
  function release(batch: Job[]) {
    for (const job of batch) {
      if (job.move) { ready.push(job); continue; }
      // Empty slots carry forward the time at which their own sources become available.
      const after = job.empty ? job.earliest : job.start + job.length + rest;
      for (const m of children.get(job.m) ?? []) {
        const child = byMatch.get(m)!;
        child.earliest = Math.max(child.earliest, after);
        if (!--child.remaining) batch.push(child);
      }
    }
    ready.sort(compare);
  }
  release(jobs.filter(j => !j.remaining));
  const slots: ScheduleSlot[] = [], days = new Map<string, SchedulePlan['days'][number]>();
  // Always dispatch the earliest possible start. Only fixed reservations can be in
  // the future, so each resource needs just one free-time cursor for new slots.
  while (ready.length) {
    let best = Infinity, index = -1, venue = -1;
    const floor = Math.min(...stages.map(s => s.free));
    for (let i = 0; i < ready.length && best > floor; i++) {
      const job = ready[i];
      let time = Math.max(floor, job.earliest);
      for (const team of job.teams) time = Math.max(time, team.free);
      while (time < best) {
        const start = window.fit(time, job.length);
        if (start >= best) break;
        time = start;
        for (const team of job.teams) time = nextGap(team, time, job.length);
        if (time !== start) continue;
        let next = Infinity;
        for (let v = 0; v < stages.length; v++) {
          const gap = nextGap(stages[v], time, job.length);
          if (gap === time) { best = time; index = i; venue = v; break; }
          next = Math.min(next, gap);
        }
        time = next;
      }
    }
    const [job] = ready.splice(index, 1);
    job.move = false;
    job.start = best;
    const end = best + job.length;
    stages[venue].free = end;
    for (const team of job.teams) team.free = end + rest;
    const scheduledAt = new Date(best).toISOString(), endsAt = new Date(end).toISOString();
    slots.push({ matchId: job.m.id, scheduledAt, endsAt, venue: venues[venue], ...(job.length > window.duration ? { late: true as const } : {}) });
    const date = window.date(best);
    const entry = days.get(date) ?? { date, matches: 0, first: scheduledAt, last: endsAt };
    entry.matches++;
    if (entry.last < endsAt) entry.last = endsAt;
    days.set(date, entry);
    if (children.has(job.m)) release([job]);
  }
  return { slots, days: [...days.values()] };
}

export function applySchedule(matches: Match[], plan: SchedulePlan) {
  const byId = new Map(matches.map(m => [m.id, m]));
  for (const slot of plan.slots) {
    const m = byId.get(slot.matchId)!;
    m.scheduledAt = slot.scheduledAt;
    m.tournament!.venue = slot.venue;
  }
}

const lengthOf = (event: Tournament, m: Match) => (event.config.schedule?.minutes[m.format as BestOf] ?? event.config.intervalMinutes) * minute;
const takesPlace = (m: Match) => !['bye', 'skipped'].includes(m.tournament!.state) && !m.tournament!.walkoverTeamId;

/** Matches that start before one of their own sources has ended, plus the planned rest. Byes and walkovers take no time. */
export function earlyMatches(event: Tournament, matches: Match[]): Map<Match, { source: Match; ends: number }> {
  const { ordered, parents } = dependencies(matches), rest = (event.config.schedule?.restMinutes ?? 0) * minute;
  const ends = new Map<Match, { at: number; by?: Match }>(), early = new Map<Match, { source: Match; ends: number }>();
  for (const m of ordered) {
    let latest: { at: number; by?: Match } = { at: -Infinity };
    for (const p of parents.get(m)!) if (ends.get(p)!.at > latest.at) latest = ends.get(p)!;
    if (!takesPlace(m)) { ends.set(m, latest); continue; }
    const start = Date.parse(m.scheduledAt);
    if (latest.by && latest.at + rest > start && m.tournament!.state !== 'complete') early.set(m, { source: latest.by, ends: latest.at });
    ends.set(m, { at: start + lengthOf(event, m), by: m });
  }
  return early;
}

/**
 * Moves the matches that follow `moved` and would now start too early, and only those.
 * Matches in `known` were early before; somebody chose that time.
 */
export function settleFollowers(event: Tournament, matches: Match[], moved: ReadonlySet<string>, locked: ReadonlySet<string>, known: ReadonlySet<Match>) {
  const { ordered, parents } = dependencies(matches), after = new Set<Match>();
  for (const m of ordered) if ([...parents.get(m)!].some(p => moved.has(p.id) || after.has(p))) after.add(m);
  for (let i = 0; i < matches.length; i++) {
    const early = [...earlyMatches(event, matches)].filter(([m]) => after.has(m) && !moved.has(m.id) && !locked.has(m.id) && !known.has(m));
    if (!early.length) return;
    if (event.config.schedule) {
      applySchedule(matches, planSchedule(event, matches, { from: event.config.startAt, matchIds: new Set(early.map(([m]) => m.id)) }));
      continue;
    }
    // Without a daily plan a match takes the first free gap on its stage.
    const [m, { ends }] = early[0], length = lengthOf(event, m), venue = m.tournament!.venue?.trim() ?? '';
    const busy = matches.filter(o => o !== m && takesPlace(o) && (o.tournament!.venue?.trim() ?? '') === venue && !early.some(([e]) => e === o))
      .map(o => [Date.parse(o.scheduledAt), Date.parse(o.scheduledAt) + lengthOf(event, o)]).sort((a, b) => a[0] - b[0]);
    let start = ends;
    for (const [from, to] of busy) if (from < start + length && to > start) start = to;
    m.scheduledAt = new Date(start).toISOString();
  }
}
