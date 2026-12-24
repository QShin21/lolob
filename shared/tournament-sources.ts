import type { Match, Side } from './types';
import type { Tournament, TournamentEntry, TournamentMatch } from './tournament-types';

export function successors(event: Tournament) {
  const mapping = new Map<string, string>();
  // A replacement may itself have been replaced since the last saved result.
  for (const { from, to } of [...(event.adjustments?.replacements ?? [])].reverse()) {
    mapping.set(from, mapping.get(to) ?? to);
  }
  return (id: string) => mapping.get(id) ?? id;
}

export function currentTeamIds(event: Tournament): string[] {
  return event.config.teamIds.map(successors(event));
}

export function referencedTeamIds(event: Tournament, matches: Match[]): string[] {
  const ids = new Set([...event.config.teamIds, ...event.teams.map(t => t.id)]);
  for (const { from, to } of event.adjustments?.replacements ?? []) {
    ids.add(from);
    ids.add(to);
  }
  for (const m of matches) {
    const meta = m.tournament;
    if (meta?.tournamentId !== event.id) continue;
    for (const entry of [meta.blue, meta.red, meta.override?.blue, meta.override?.red]) {
      if (entry?.kind === 'team') ids.add(entry.teamId);
    }
  }
  return [...ids];
}

export function originalSide(match: Match, side: Side): Side {
  return match.tournament!.sidesSwapped ? (side === 'blue' ? 'red' : 'blue') : side;
}

export function sourceEntry(match: Match, side: Side): TournamentEntry {
  const meta = match.tournament!, key = originalSide(match, side);
  return meta.override?.[key] ?? meta[key];
}

export function counts(meta: TournamentMatch) {
  return meta.stage !== 'extra' || meta.extra?.counts;
}

/** The finalist who may lose once more: fewer defeats on the way, or the upper-bracket place when that is level. */
export function upperFinalist(matches: Match[], final: Match, current: (id: string) => string = id => id): string | undefined {
  const teams = [final.blueTeamId, final.redTeamId].map(current);
  if (final.tournament!.sidesSwapped) teams.reverse();
  const defeats = teams.map(id => matches.filter(m => beforeFinal(m) && m.tournament!.loserTeamId && current(m.tournament!.loserTeamId) === id).length);
  return teams[defeats[1] < defeats[0] ? 1 : 0] || undefined;
}

const beforeFinal = (m: Match) => m.tournament!.stage === 'upper' || m.tournament!.stage === 'lower';
/** Whether a decider is needed is only known once nothing can still change the finalists' defeats. */
export const bracketsDone = (matches: Match[], done: (m: Match) => boolean) => matches.every(m => !beforeFinal(m) || done(m));

export function dependencies(matches: Match[]) {
  const ids = new Map(matches.map(m => [m.id, m]));
  const rounds = new Map<number, Match[]>(), groups = new Map<string, Match[]>();
  for (const m of matches) {
    const meta = m.tournament!;
    if (meta.stage === 'swiss') {
      if (!rounds.has(meta.round)) rounds.set(meta.round, []);
      rounds.get(meta.round)!.push(m);
    }
    if (meta.group && counts(meta)) {
      if (!groups.has(meta.group)) groups.set(meta.group, []);
      groups.get(meta.group)!.push(m);
    }
  }
  // The automatic seats of a round are filled once every team chosen by hand is known.
  const chosen = new Map([...rounds].map(([round, own]) => [round, own.flatMap(m => [sourceEntry(m, 'blue'), sourceEntry(m, 'red')]).flatMap(e => e.kind === 'winner' || e.kind === 'loser' ? [e.matchId] : [])]));
  const parents = new Map<Match, Set<Match>>(), children = new Map<Match, Match[]>();
  for (const m of matches) {
    const meta = m.tournament!, required = new Set<Match>();
    const add = (id: string) => {
      const parent = ids.get(id);
      if (!parent) throw new Error(`「${m.title}」的来源场次不存在，请重新选择本届对阵`);
      required.add(parent);
    };
    if (meta.resetOf) {
      add(meta.resetOf);
      for (const p of matches) if (beforeFinal(p)) required.add(p);
    }
    if (meta.stage === 'swiss') {
      for (const p of rounds.get(meta.round - 1) ?? []) required.add(p);
      if ([sourceEntry(m, 'blue'), sourceEntry(m, 'red')].some(e => e.kind === 'swiss')) for (const id of chosen.get(meta.round)!) add(id);
    }
    for (const e of [sourceEntry(m, 'blue'), sourceEntry(m, 'red')]) {
      if (e.kind === 'winner' || e.kind === 'loser') add(e.matchId);
      if (e.kind === 'rank') for (const p of groups.get(e.group) ?? []) required.add(p);
    }
    parents.set(m, required);
    for (const parent of required) {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent)!.push(m);
    }
  }
  const remaining = new Map(matches.map(m => [m, parents.get(m)!.size]));
  const ordered = matches.filter(m => !remaining.get(m));
  for (const m of ordered) {
    for (const child of children.get(m) ?? []) {
      const count = remaining.get(child)! - 1;
      remaining.set(child, count);
      if (!count) ordered.push(child);
    }
  }
  if (ordered.length !== matches.length) {
    const blocked = matches.find(m => remaining.get(m))!;
    throw new Error(`「${blocked.title}」的来源形成循环依赖，请更换来源或恢复自动对阵`);
  }
  return { ordered, parents, children };
}
