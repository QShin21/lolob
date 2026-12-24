import type { Match } from './types';
import type { TournamentEntry, TournamentMatch } from './tournament-types';

/** Geometry only. The interface draws cards and lines from it, and it can be reused by a programme scene. */
export interface BracketSize { width: number; height: number; columnGap: number; rowGap: number; sectionGap: number; header: number }
export type BracketSection = 'knockout' | 'upper' | 'lower' | 'final';
export interface BracketNode { matchId: string; section: BracketSection; column: number; x: number; y: number }
export interface BracketLink { from: string; to: string; kind: 'winner' | 'loser'; points: [number, number][] }
export interface BracketLayout {
  width: number;
  height: number;
  nodes: BracketNode[];
  links: BracketLink[];
  headings: { section: BracketSection; stage: TournamentMatch['stage']; round: number; x: number; y: number }[];
}
export const bracketSize: BracketSize = { width: 208, height: 64, columnGap: 40, rowGap: 14, sectionGap: 44, header: 30 };

const bracketStages = ['knockout', 'upper', 'lower', 'final', 'reset'] as const;
export const inBracket = (m: Match) => (bracketStages as readonly string[]).includes(m.tournament?.stage ?? '');
const section = (m: Match): BracketSection => {
  const stage = m.tournament!.stage;
  return stage === 'final' || stage === 'reset' ? 'final' : stage as 'knockout' | 'upper' | 'lower';
};
/** Sources in force. A manual choice replaces the generated one. */
export const entriesOf = (m: Match): [TournamentEntry, TournamentEntry] => [m.tournament!.override?.blue ?? m.tournament!.blue, m.tournament!.override?.red ?? m.tournament!.red];

/** Matches that can never have two participants: a bye, or the loser slot fed by one. */
export function emptyMatches(matches: Match[]): Set<string> {
  const byId = new Map(matches.map(m => [m.id, m])), filled = new Map<string, number>();
  const count = (m: Match, trail: Set<string>): number => {
    const known = filled.get(m.id);
    if (known !== undefined) return known;
    if (trail.has(m.id)) return 2;
    const next = new Set(trail).add(m.id);
    const present = (e: TournamentEntry) => {
      if (e.kind === 'bye') return false;
      if (e.kind !== 'winner' && e.kind !== 'loser') return true;
      const source = byId.get(e.matchId);
      return !source || count(source, next) >= (e.kind === 'winner' ? 1 : 2);
    };
    const total = entriesOf(m).filter(present).length;
    filled.set(m.id, total);
    return total;
  };
  return new Set(matches.filter(m => count(m, new Set()) < 2).map(m => m.id));
}

type Played = { matchId: string; kind: 'winner' | 'loser' } | undefined;
const followed = new WeakMap<Set<string>, Map<string, Played>>();
/** Follows a source through byes to the match that is really played, if there is one. Results are kept per set of empty matches. */
export function playedSource(entry: TournamentEntry, byId: Map<string, Match>, empty: Set<string>): Played {
  if (entry.kind !== 'winner' && entry.kind !== 'loser') return undefined;
  const source = byId.get(entry.matchId);
  if (!source) return undefined;
  if (!empty.has(source.id)) return { matchId: source.id, kind: entry.kind };
  if (entry.kind === 'loser') return undefined;
  if (!followed.has(empty)) followed.set(empty, new Map());
  const known = followed.get(empty)!;
  if (known.has(source.id)) return known.get(source.id);
  known.set(source.id, undefined);
  let result: Played;
  for (const e of entriesOf(source)) {
    if (e.kind === 'bye') continue;
    if (e.kind !== 'winner' && e.kind !== 'loser') break;
    result = playedSource(e, byId, empty);
    if (result || leadsToTeam(e, byId)) break;
  }
  known.set(source.id, result);
  return result;
}
function leadsToTeam(entry: TournamentEntry, byId: Map<string, Match>): boolean {
  let current: TournamentEntry | undefined = entry;
  for (let hops = 0; current && hops <= byId.size; hops++) {
    if (current.kind === 'team' || current.kind === 'rank') return true;
    if (current.kind !== 'winner') return false;
    const source = byId.get(current.matchId);
    current = source && entriesOf(source).find(e => e.kind !== 'bye');
  }
  return false;
}

export function bracketLayout(all: Match[], size: BracketSize = bracketSize): BracketLayout {
  const matches = all.filter(inBracket), byId = new Map(matches.map(m => [m.id, m]));
  const empty = emptyMatches(matches), shown = matches.filter(m => !empty.has(m.id));
  if (!shown.length) return { width: 0, height: 0, nodes: [], links: [], headings: [] };
  const row = new Map<string, number>(), pitch = size.height + size.rowGap;

  // Lower round n takes the losers of upper round n / 2 + 1, so this order keeps every line moving right.
  const step = (m: Match) => {
    const { stage, round } = m.tournament!;
    if (stage === 'upper') return round === 1 ? 0 : round * 2 - 3;
    return stage === 'final' ? 1000 : stage === 'reset' ? 1001 : stage === 'lower' ? round : round - 1;
  };
  const steps = [...new Set(shown.map(step))].sort((a, b) => a - b);
  const column = (m: Match) => steps.indexOf(step(m));

  // Leaves take consecutive rows; a parent sits between its children. The generated topology decides
  // the order, so a manual change moves a line and leaves every card where people expect it.
  const place = (kind: BracketSection) => {
    const own = matches.filter(m => section(m) === kind), ids = new Set(own.map(m => m.id));
    let next = 0;
    const visited = new Set<string>();
    const walk = (m: Match): number[] => {
      if (visited.has(m.id)) return [];
      visited.add(m.id);
      const children = [m.tournament!.blue, m.tournament!.red].flatMap(e => e.kind === 'winner' && ids.has(e.matchId) ? walk(byId.get(e.matchId)!) : []);
      if (empty.has(m.id)) return children;
      const y = children.length ? (children[0] + children[children.length - 1]) / 2 : next++;
      row.set(m.id, y);
      return [y];
    };
    for (const m of [...own].reverse()) walk(m);
    return next;
  };
  const top = new Map<BracketSection, number>();
  let height = 0;
  for (const kind of ['knockout', 'upper', 'lower'] as const) {
    if (!shown.some(m => section(m) === kind)) continue;
    if (height) height += size.sectionGap;
    top.set(kind, height + size.header);
    height += size.header + place(kind) * pitch - size.rowGap;
  }
  const y = new Map<string, number>();
  for (const m of shown) if (section(m) !== 'final') y.set(m.id, top.get(section(m))! + row.get(m.id)! * pitch);
  const finals = shown.filter(m => section(m) === 'final');
  if (finals.length) {
    const feeds = entriesOfFinal(finals[0]).map(e => playedSource(e, byId, empty)).flatMap(s => s && y.has(s.matchId) ? [y.get(s.matchId)!] : []);
    const middle = feeds.length ? feeds.reduce((a, b) => a + b, 0) / feeds.length : size.header;
    for (const m of finals) y.set(m.id, Math.max(size.header, middle));
    top.set('final', Math.max(size.header, middle));
    height = Math.max(height, middle + size.height);
  }
  const x = (m: Match) => column(m) * (size.width + size.columnGap);
  const nodes = shown.map(m => ({ matchId: m.id, section: section(m), column: column(m), x: x(m), y: y.get(m.id)! }));
  const at = new Map(nodes.map(n => [n.matchId, n]));

  const links: BracketLink[] = [];
  for (const m of shown) entriesOf(m).forEach((entry, slot) => {
    const source = playedSource(entry, byId, empty), from = source && at.get(source.matchId), to = at.get(m.id)!;
    if (!source || !from) return;
    const start: [number, number] = [from.x + size.width, from.y + size.height / 2];
    const end: [number, number] = [to.x, to.y + size.height * (slot ? .75 : .25)];
    // A loser turns down right after its card; a winner turns just before the next one.
    const turn = source.kind === 'loser' ? start[0] + size.columnGap * .35 : end[0] - size.columnGap / 2;
    links.push({ from: source.matchId, to: m.id, kind: source.kind, points: [start, [turn, start[1]], [turn, end[1]], end] });
  });
  const seen = new Set<string>(), headings: BracketLayout['headings'] = [];
  for (const m of shown) {
    const { stage, round } = m.tournament!, key = `${stage}:${round}`;
    if (seen.has(key)) continue;
    seen.add(key);
    headings.push({ section: section(m), stage, round, x: x(m), y: top.get(section(m))! - size.header });
  }
  return { width: steps.length * (size.width + size.columnGap) - size.columnGap, height, nodes, links, headings };
}
const entriesOfFinal = (m: Match) => [m.tournament!.blue, m.tournament!.red];

/** Every match on the way into and out of one match, including itself. */
export function bracketPath(layout: BracketLayout, matchId: string): Set<string> {
  const path = new Set([matchId]);
  const follow = (id: string, near: 'from' | 'to', far: 'from' | 'to') => {
    for (const link of layout.links) if (link[near] === id && !path.has(link[far])) { path.add(link[far]); follow(link[far], near, far); }
  };
  follow(matchId, 'to', 'from');
  const before = new Set(path);
  path.clear(); path.add(matchId);
  follow(matchId, 'from', 'to');
  return new Set([...before, ...path]);
}
