import type { BroadcastState, Match } from './types';
import type { Tournament, TournamentConfig } from './tournament-types';

export const tournamentBestOf = ['BO1','BO3','BO5','BO7'] as const;

export function groupIndexes(config: TournamentConfig) {
  return config.grouping ?? config.teamIds.map((_, i) => {
    const position = i % config.groupCount;
    return Math.floor(i / config.groupCount) % 2 ? config.groupCount - 1 - position : position;
  });
}

/** Only changes that alter pairings need a new draw. Ignore hidden form fields. */
export function drawChanged(before: TournamentConfig, next: TournamentConfig) {
  if (next.format !== before.format || next.teamIds.length !== before.teamIds.length ||
      next.teamIds.some((id,i)=>before.teamIds[i]!==id)) return true;
  switch (next.format) {
    case 'swiss': return before.swissRounds !== next.swissRounds;
    case 'double-elimination': return before.grandFinalReset !== next.grandFinalReset;
    case 'round-robin': return before.legs !== next.legs;
    case 'groups-knockout': {
      const groups = groupIndexes(next);
      return before.groupCount !== next.groupCount || before.advancePerGroup !== next.advancePerGroup ||
        before.legs !== next.legs || groupIndexes(before).some((g, i) => g !== groups[i]);
    }
    default: return false;
  }
}

export function matchLoaded(state: BroadcastState, m: Match) {
  const suffix = ':schedule:' + m.id;
  return !!(state.match.seriesId?.endsWith(suffix) || state.production?.program?.match.seriesId?.endsWith(suffix));
}

export function resultMatchId(result: { matchId?: string; seriesId?: string }) {
  return result.matchId || result.seriesId?.split(':schedule:')[1];
}

/** A bye is marked finished for presentation, but has no actual result. */
export function protectedMatchIds(state: BroadcastState, event: Tournament): Set<string> {
  const ids = new Set<string>();
  for (const result of state.gameResults ?? []) {
    const id = resultMatchId(result);
    if (id) ids.add(id);
  }
  for (const attempt of state.production?.invalidAttempts ?? []) {
    const id = attempt.result && resultMatchId(attempt.result);
    if (id) ids.add(id);
  }
  for (const match of state.schedule) {
    if (match.tournament?.tournamentId !== event.id) continue;
    if (match.tournament.manualResult || (match.tournament.state==='complete' && !match.tournament.walkoverTeamId) || match.status==='live' ||
        matchLoaded(state, match)) ids.add(match.id);
  }
  return ids;
}

export function scheduleOpen(match: Match, locked: Set<string>) {
  return !locked.has(match.id) && match.status==='scheduled' &&
    (match.tournament?.state==='ready' || match.tournament?.state==='waiting');
}

export function roundName(m: Match) {
  const meta=m.tournament!;
  const round='第 '+meta.round+' 轮';
  switch (meta.stage) {
    case 'upper': return '胜者组 · '+round;
    case 'lower': return '败者组 · '+round;
    case 'final': return '总决赛';
    case 'reset': return '总决赛重置场';
    case 'swiss': return '瑞士轮 · '+round;
    case 'league': return '循环赛 · '+round;
    case 'group': return meta.group+' 组 · '+round;
    case 'knockout': return '淘汰赛 · '+round;
    case 'extra': return '加赛';
  }
}

export function initialPairing(m: Match) {
  const meta=m.tournament;
  return !!meta && (meta.stage==='knockout'||meta.stage==='upper') && meta.round===1 &&
    meta.blue.kind==='team' && meta.red.kind==='team';
}

/** Swap the selected seeds instead of copying a team into two slots. */
export function exchangeSeeds(ids: string[], before: [string,string], after: [string,string]) {
  if (after[0]===after[1] || [...after,...before].some(id=>!ids.includes(id))) throw new Error('请选择两支不同的参赛战队');
  const result=[...ids], positions=before.map(id=>ids.indexOf(id));
  for (const [i,id] of after.entries()) {
    const from=result.indexOf(id), to=positions[i];
    [result[from],result[to]]=[result[to],result[from]];
  }
  return result;
}
