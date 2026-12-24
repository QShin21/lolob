import type { BroadcastState, Match } from './types';
import type { BestOf, Tournament, TournamentWarning } from './tournament-types';
import { currentTeamIds, successors } from './tournament-sources';
import { dailyWindow, earlyMatches } from './tournament-schedule';
import { roundName } from './tournament-edit';

export function arrangementWarnings(state: BroadcastState, event: Tournament): TournamentWarning[] {
  const warnings: TournamentWarning[] = [];
  const matches = state.schedule.filter(m => m.tournament?.tournamentId === event.id);
  const current = successors(event), names = new Map(state.teams.map(t => [t.id, t.name]));
  const name = (id: string) => names.get(id) ?? id;
  const rounds = new Map<string, Set<string>>(), met = new Set<string>();
  const swissRound = Math.max(0, ...matches.filter(m => m.tournament!.stage === 'swiss' && m.tournament!.state !== 'waiting').map(m => m.tournament!.round));
  const first = new Set<string>();
  for (const m of matches) {
    const meta = m.tournament!;
    if (meta.stage === 'extra') continue;
    const key = meta.stage + meta.round;
    if (!rounds.has(key)) rounds.set(key, new Set());
    const seen = rounds.get(key)!;
    const teams = [m.blueTeamId, m.redTeamId].filter(Boolean).map(current);
    for (const id of teams) {
      if (seen.has(id)) warnings.push({ kind: 'duplicate', teamId: id, matchId: m.id, text: `${name(id)}在${roundName(m)}重复出场，请核对「${m.title}」` });
      seen.add(id);
      if (meta.stage === 'swiss' ? meta.round === swissRound : meta.round === 1 && ['knockout','upper','league','group'].includes(meta.stage) &&
          !(meta.stage === 'knockout' && event.groups.length)) first.add(id);
    }
    if (meta.stage === 'swiss' && teams.length === 2) {
      const pair = JSON.stringify(teams.sort());
      if (met.has(pair)) warnings.push({ kind: 'rematch', matchId: m.id, text: `「${m.title}」的${teams.map(name).join('与')}已经交手，请核对配对` });
      met.add(pair);
    }
  }
  const absent = new Set(event.adjustments?.withdrawn?.map(w => current(w.teamId)));
  for (const id of currentTeamIds(event)) {
    const group = event.groups.find(g => g.teamIds.includes(id));
    const ring = group?.teamIds ?? currentTeamIds(event);
    if ((group || event.config.format === 'round-robin') && ring.length % 2 && ring[0] === id) continue;
    if (!first.has(id) && !absent.has(id)) warnings.push({ kind: 'idle', teamId: id, text: `${name(id)}在${swissRound ? '瑞士轮第 ' + swissRound + ' 轮' : '首轮'}没有比赛，请检查对阵` });
  }
  // An event with a broken source is reported by the derivation; its other warnings stay useful.
  let early: ReturnType<typeof earlyMatches> = new Map();
  try { early = earlyMatches(event, matches); } catch { /* see above */ }
  for (const [m, { source, ends }] of early) warnings.push({ kind: 'time', matchId: m.id, text: ends > Date.parse(m.scheduledAt)
    ? `「${m.title}」早于前序的「${source.title}」结束，请调整开赛时间` : `「${m.title}」距前序的「${source.title}」结束不足 ${event.config.schedule!.restMinutes} 分钟，请留出休息时间` });
  const schedule = event.config.schedule, window = schedule && dailyWindow(schedule);
  const busy = new Map<string, { end: number; match: Match }>();
  for (const m of matches.sort((a,b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))) {
    const meta = m.tournament!;
    if (meta.state === 'bye' || meta.state === 'skipped') continue;
    const start = Date.parse(m.scheduledAt), end = start + 60000 * (schedule?.minutes[m.format as BestOf] ?? event.config.intervalMinutes);
    if (window && end > window.opening(start) + window.duration) warnings.push({ kind: 'late', matchId: m.id, text: `「${m.title}」预计超过当日时段，请提前开赛或延长时段` });
    const check = (key: string, label: string, teamId?: string) => {
      const prior = busy.get(key);
      if (prior && prior.end > start) warnings.push({ kind: 'time', matchId: m.id, ...(teamId ? { teamId } : {}),
        text: `${label}在「${prior.match.title}」与「${m.title}」时间重叠，请调整开赛时间` });
      if (!prior || prior.end < end) busy.set(key, { end, match: m });
    };
    for (const id of [m.blueTeamId, m.redTeamId].filter(Boolean).map(current)) check('team:' + id, name(id), id);
    const venue = meta.venue?.trim() || schedule?.venues[0].trim() || '默认直播台';
    check('venue:' + venue, venue);
  }
  return warnings;
}
