import type { BroadcastState, Match } from './types';
import type { Tournament } from './tournament-types';
import { matchLoaded } from './tournament-edit';
import { winTarget } from './tournaments';
import { emptyMatches, entriesOf, playedSource } from './tournament-bracket';

export interface MatchDay { key: string; matches: Match[]; open: number; finished: boolean }

const byTime = (a: Match, b: Match) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) || a.tournament!.order - b.tournament!.order;
const played = (m: Match) => m.tournament!.state === 'complete';
/** Byes and unused decider slots never take place, so lists leave them out. */
export const takesPlace = (m: Match) => !['bye', 'skipped'].includes(m.tournament!.state);

const pad = (n: number) => String(n).padStart(2, '0');
const minutes = (clock: string) => { const [h, m] = clock.split(':').map(Number); return h * 60 + m; };
/** The competition day of a moment. After midnight, a window that crosses it still belongs to the evening before. */
export function dayKey(event: Pick<Tournament, 'config'>, time: string | number): string {
  const schedule = event.config.schedule, at = new Date(time);
  if (!schedule) return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  const local = new Date(at.getTime() + schedule.utcOffset * 60000);
  const start = minutes(schedule.dayStart), end = minutes(schedule.dayEnd), clock = local.getUTCHours() * 60 + local.getUTCMinutes();
  if (end <= start && clock < end) local.setUTCDate(local.getUTCDate() - 1);
  return local.toISOString().slice(0, 10);
}

export function matchDays(event: Pick<Tournament, 'config'>, matches: Match[], /** Also list byes and unused slots. */ empty = false): MatchDay[] {
  const days = new Map<string, Match[]>();
  for (const m of matches.filter(m => empty || takesPlace(m)).sort(byTime)) {
    const key = dayKey(event, m.scheduledAt);
    if (!days.has(key)) days.set(key, []);
    days.get(key)!.push(m);
  }
  return [...days].map(([key, rows]) => { const open = rows.filter(m => takesPlace(m) && !played(m)).length; return { key, matches: rows, open, finished: !open }; });
}

/** Where the list opens: today when it has matches, otherwise the first day with something left to play. */
export function openingDay(event: Pick<Tournament, 'config'>, days: MatchDay[], now: number): string | undefined {
  const today = dayKey(event, now);
  return (days.find(d => d.key === today && !d.finished) ?? days.find(d => !d.finished) ?? days.at(-1))?.key;
}

export function tournamentFocus(state: BroadcastState, matches: Match[], limit = 4): { current: Match[]; next: Match[] } {
  const open = matches.filter(m => m.tournament!.state === 'ready').sort(byTime);
  const current = open.filter(m => m.status === 'live' || matchLoaded(state, m));
  // One card per stage, then whatever else is earliest.
  const waiting = open.filter(m => !current.includes(m)), venues = new Set<string>(), first: Match[] = [];
  for (const m of waiting) { const venue = m.tournament!.venue ?? ''; if (!venues.has(venue)) { venues.add(venue); first.push(m); } }
  const next = [...first, ...waiting.filter(m => !first.includes(m))].slice(0, limit).sort(byTime);
  return { current, next };
}

/** Where the two teams of a match go next, looking through byes. */
export function advancement(matches: Match[], match: Match): { winner?: Match; loser?: Match } {
  const byId = new Map(matches.map(m => [m.id, m])), empty = emptyMatches(matches), result: { winner?: Match; loser?: Match } = {};
  for (const m of matches) {
    if (empty.has(m.id) || m.id === match.id) continue;
    // The decider takes both finalists again and depends on the result, so the panel does not promise it.
    if (m.tournament!.resetOf) continue;
    for (const entry of entriesOf(m)) {
      const source = playedSource(entry, byId, empty);
      if (source?.matchId === match.id) result[source.kind] ??= m;
    }
  }
  return result;
}

/** Every finished score of a series, blue wins first, each from clear to close. */
export function legalScores(format: string): { blue: [number, number][]; red: [number, number][] } {
  const target = winTarget(format), losses = Array.from({ length: target }, (_, i) => i);
  return { blue: losses.map(n => [target, n]), red: losses.map(n => [n, target]).reverse() as [number, number][] };
}
