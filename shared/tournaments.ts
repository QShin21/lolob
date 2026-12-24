import type { BroadcastState, Match, Side, Team } from './types';
import { applySchedule, planSchedule, validateSchedule } from './tournament-schedule';
import { bracketsDone, counts, dependencies, successors, upperFinalist } from './tournament-sources';
import { groupIndexes, protectedMatchIds, resultMatchId } from './tournament-edit';
import type { Standing, Tournament, TournamentConfig, TournamentEntry, TournamentMatch } from './tournament-types';

export const tournamentFormats = {
  'single-elimination': '单败淘汰', 'double-elimination': '双败淘汰',
  'round-robin': '循环赛', 'groups-knockout': '小组循环 + 淘汰', swiss: '瑞士轮',
} as const;
export const tournamentStates = { waiting: '等待前序赛果', ready: '可开赛', bye: '轮空晋级', complete: '已完成', skipped: '无需进行' };
export const winTarget = (format: string) => Math.floor(Number(format.slice(2)) / 2) + 1;
const teamEntry = (teamId: string): TournamentEntry => ({ kind: 'team', teamId });
const bye = (): TournamentEntry => ({ kind: 'bye' });
const from = (kind: 'winner' | 'loser', matchId: string): TournamentEntry => ({ kind, matchId });
const done = (m: Match) => !!m.tournament && ['complete', 'bye', 'skipped'].includes(m.tournament.state);

export function validateTournament(config: TournamentConfig, teams: Team[]): void {
  if (!config || typeof config.name !== 'string' || !config.name.trim() || config.name.length > 100) throw new Error('请填写 1–100 字赛事名称');
  if (!Object.hasOwn(tournamentFormats, config.format)) throw new Error('请选择支持的赛制');
  if (!Array.isArray(config.teamIds) || config.teamIds.length < 2 || config.teamIds.length > 64 || new Set(config.teamIds).size !== config.teamIds.length || config.teamIds.some(id => !teams.some(t => t.id === id))) throw new Error('请选择 2–64 支不同的已建档战队');
  if (![config.bestOf, config.finalBestOf].every(f => ['BO1', 'BO3', 'BO5', 'BO7'].includes(f))) throw new Error('每场局数支持 BO1、BO3、BO5、BO7');
  if (typeof config.startAt !== 'string' || !Number.isFinite(Date.parse(config.startAt))) throw new Error('请设置有效的开赛时间');
  if (!Number.isInteger(config.intervalMinutes) || config.intervalMinutes < 1 || config.intervalMinutes > 10080) throw new Error('对阵间隔需为 1–10080 分钟');
  if (![1, 2].includes(config.legs) || typeof config.grandFinalReset !== 'boolean') throw new Error('循环次数或双败决赛设置无效');
  if (config.format === 'groups-knockout' && (!Number.isInteger(config.groupCount) || config.groupCount < 2 || config.groupCount > 16 || Math.floor(config.teamIds.length / config.groupCount) < 2 || !Number.isInteger(config.advancePerGroup) || config.advancePerGroup < 1 || config.advancePerGroup > Math.floor(config.teamIds.length / config.groupCount))) throw new Error('每组需容纳晋级名额，至少分成两组');
  if (config.schedule !== undefined) validateSchedule(config.schedule);
  if (config.format === 'groups-knockout' && config.grouping !== undefined) {
    const groups = config.grouping;
    if (!Array.isArray(groups) || groups.length !== config.teamIds.length || groups.some(g => !Number.isInteger(g) || g < 0 || g >= config.groupCount)) throw new Error('请为每支队伍选择本届的一个小组');
    for (let i = 0; i < config.groupCount; i++) {
      if (groups.filter(g => g === i).length < Math.max(2, config.advancePerGroup)) throw new Error(`${String.fromCharCode(65+i)} 组队伍不足，请至少安排两队并满足晋级名额`);
    }
  }
  if (config.format === 'swiss' && (!Number.isInteger(config.swissRounds) || config.swissRounds < 1 || config.swissRounds > config.teamIds.length - 1)) throw new Error('瑞士轮轮数需为 1 至参赛队数减 1');
}

/** Stable seed placement gives the highest seeds the byes, and keeps 1/2 apart. */
export function seedOrder(size: number): number[] {
  let order = [1, 2];
  for (let n = 4; n <= size; n *= 2) order = order.flatMap(seed => [seed, n + 1 - seed]);
  return order;
}

export function buildTournament(id: string, config: TournamentConfig, teams: Team[], createdAt = new Date().toISOString()): { tournament: Tournament; matches: Match[] } {
  validateTournament(config, teams);
  const tournament: Tournament = { id, config: structuredClone({ ...config, name: config.name.trim() }), createdAt, teams: config.teamIds.map(id => structuredClone(teams.find(t => t.id === id)!)), groups: [], assetIds: [], status: 'scheduled', history: [] };
  if (config.format !== 'groups-knockout') delete tournament.config.grouping;
  const matches: Match[] = [];
  const add = (label: string, stage: TournamentMatch['stage'], round: number, blue: TournamentEntry, red: TournamentEntry, extra: Partial<TournamentMatch> = {}, final = false) => {
    const order = matches.length;
    const match: Match = { id: `${id}-m${order + 1}`, title: `${config.name.trim()} · ${label}`, blueTeamId: '', redTeamId: '', format: final ? config.finalBestOf : config.bestOf, scheduledAt: new Date(Date.parse(config.startAt) + order * config.intervalMinutes * 60000).toISOString(), status: 'scheduled', blueScore: 0, redScore: 0,
      tournament: { tournamentId: id, stage, round, order, blue, red, state: 'waiting', label, ...extra } };
    matches.push(match); return match.id;
  };
  const knockout = (entries: TournamentEntry[], stage: 'knockout' | 'upper', alreadySeeded = false) => {
    const size = 2 ** Math.ceil(Math.log2(entries.length));
    let slots = alreadySeeded ? [...entries, ...Array.from({ length: size - entries.length }, bye)] : seedOrder(size).map(seed => entries[seed - 1] ?? bye());
    const rounds: string[][] = [];
    for (let round = 1; slots.length > 1; round++) {
      const ids: string[] = [], last = slots.length === 2;
      for (let i = 0; i < slots.length; i += 2) ids.push(add(`${stage === 'upper' ? '胜者组' : '淘汰赛'} ${last ? '决赛' : `第 ${round} 轮`} · ${i / 2 + 1}`, stage, round, slots[i], slots[i + 1], {}, last && stage === 'knockout'));
      rounds.push(ids); slots = ids.map(id => from('winner', id));
    }
    return rounds;
  };
  const roundRobin = (ids: string[], group?: string) => {
    for (const { blue, red, round } of roundRobinPairs(ids, config.legs)) {
      add(`${group ? `${group} 组` : '循环赛'} · 第 ${round} 轮`, group ? 'group' : 'league', round, teamEntry(blue), teamEntry(red), group ? { group } : {});
    }
  };
  const entries = config.teamIds.map(teamEntry);
  if (config.format === 'single-elimination') knockout(entries, 'knockout');
  if (config.format === 'double-elimination') {
    const upper = knockout(entries, 'upper');
    let lower: string[] = [];
    if (upper.length === 1) lower = upper[0];
    else {
      for (let i = 0; i < upper[0].length; i += 2) lower.push(add(`败者组第 1 轮 · ${i / 2 + 1}`, 'lower', 1, from('loser', upper[0][i]), from('loser', upper[0][i + 1])));
      for (let u = 1; u < upper.length; u++) {
        // Cross-feed upper losers to postpone a rematch with their former opponent.
        const previous = lower;
        lower = previous.map((l, i) => add(`败者组第 ${u * 2} 轮 · ${i + 1}`, 'lower', u * 2, from('winner', l), from('loser', upper[u][upper[u].length - 1 - i])));
        if (u < upper.length - 1) {
          const pairs: string[] = [];
          for (let i = 0; i < lower.length; i += 2) pairs.push(add(`败者组第 ${u * 2 + 1} 轮 · ${i / 2 + 1}`, 'lower', u * 2 + 1, from('winner', lower[i]), from('winner', lower[i + 1])));
          lower = pairs;
        }
      }
    }
    const final = add('总决赛', 'final', 1, from('winner', upper.at(-1)![0]), from(upper.length === 1 ? 'loser' : 'winner', lower[0]), {}, true);
    if (config.grandFinalReset) add('总决赛重置场（败者组获胜时启用）', 'reset', 2, from('loser', final), from('winner', final), { resetOf: final }, true);
  }
  if (config.format === 'round-robin') roundRobin(config.teamIds);
  if (config.format === 'groups-knockout') {
    tournament.groups = Array.from({ length: config.groupCount }, (_, i) => ({ id: String.fromCharCode(65 + i), teamIds: [] }));
    const indexes = groupIndexes(config);
    config.teamIds.forEach((id, i) => tournament.groups[indexes[i]].teamIds.push(id));
    for (const group of tournament.groups) roundRobin(group.teamIds, group.id);
    const qualifiers: TournamentEntry[] = [];
    // Seed by finish first. For the common 2/4/8-group top-two format, pair winners
    // with another group's runner-up and place a group's qualifiers in opposite halves.
    if (config.advancePerGroup === 2 && [2, 4, 8, 16].includes(config.groupCount)) {
      const groupOrder = seedOrder(config.groupCount).map(n => n - 1);
      for (const g of groupOrder) {
        qualifiers.push({ kind: 'rank', group: tournament.groups[g].id, rank: 1 }, { kind: 'rank', group: tournament.groups[g ^ 1].id, rank: 2 });
      }
      knockout(qualifiers, 'knockout', true);
    } else {
      for (let rank = 1; rank <= config.advancePerGroup; rank++) for (const group of tournament.groups) qualifiers.push({ kind: 'rank', group: group.id, rank });
      knockout(qualifiers, 'knockout');
    }
  }
  if (config.format === 'swiss') for (let round = 1; round <= config.swissRounds; round++) for (let slot = 0; slot < Math.ceil(entries.length / 2); slot++) add(`瑞士轮第 ${round} 轮 · ${slot + 1}`, 'swiss', round, { kind: 'swiss', round, slot: slot * 2 }, { kind: 'swiss', round, slot: slot * 2 + 1 });
  const temporary = { teams, schedule: matches, tournaments: [tournament], gameResults: [], match: { seriesId: '' } } as unknown as BroadcastState;
  advanceTournaments(temporary);
  let slot = 0;
  for (const match of matches) {
    match.scheduledAt = new Date(Date.parse(config.startAt) + slot * config.intervalMinutes * 60000).toISOString();
    if (!['bye', 'skipped'].includes(match.tournament!.state)) slot++;
  }
  if (config.schedule) applySchedule(matches, planSchedule(tournament, matches, { from: config.startAt }));
  return { tournament, matches };
}

export function tournamentStandings(t: Tournament, matches: Match[], group?: string, beforeRound = Infinity): Standing[] {
  const current = successors(t);
  const ids = (group ? t.groups.find(g => g.id === group)?.teamIds ?? [] : t.config.teamIds).map(current);
  const rows = new Map<string, Standing>(ids.map(teamId => [teamId, { teamId, rank: 0, played: 0, wins: 0, losses: 0, points: 0, gameWins: 0, gameLosses: 0, buchholz: 0, byes: 0 }]));
  const relevant = matches.filter(m => m.tournament?.tournamentId === t.id && counts(m.tournament) && (!group || m.tournament.group === group) && m.tournament.round < beforeRound && done(m));
  for (const m of relevant) {
    const meta = m.tournament!;
    if (meta.state === 'skipped') continue;
    for (const side of ['blue', 'red'] as const) {
      const row = rows.get(current(m[`${side}TeamId`])); if (!row) continue;
      if (meta.state === 'bye') { if (meta.stage === 'swiss') { row.byes++; row.points += 3; } continue; }
      row.played++; row.gameWins += m[`${side}Score`]; row.gameLosses += m[side === 'blue' ? 'redScore' : 'blueScore'];
      if (current(meta.winnerTeamId ?? '') === row.teamId) { row.wins++; row.points += 3; } else row.losses++;
    }
  }
  for (const edit of t.adjustments?.points ?? []) {
    const row = rows.get(current(edit.teamId));
    if (row) {
      row.adjustment = (row.adjustment ?? 0) + edit.points;
      row.points += edit.points;
    }
  }
  for (const m of relevant) if (m.tournament!.state === 'complete') {
    const a = rows.get(current(m.blueTeamId)), b = rows.get(current(m.redTeamId));
    if (a && b) { a.buchholz += b.points; b.buchholz += a.points; }
  }
  const headToHead = (a: Standing, b: Standing) => relevant.reduce((sum, m) => [current(m.blueTeamId), current(m.redTeamId)].includes(a.teamId) && [current(m.blueTeamId), current(m.redTeamId)].includes(b.teamId) ? sum + (current(m.tournament!.winnerTeamId ?? '') === b.teamId ? 1 : -1) : sum, 0);
  // Head-to-head applies only to an exact two-team tie, keeping the comparator transitive.
  const tieKey = (r: Standing) => `${r.points}:${r.gameWins - r.gameLosses}:${r.gameWins}`;
  const tieCounts = new Map<string, number>(); for (const r of rows.values()) tieCounts.set(tieKey(r), (tieCounts.get(tieKey(r)) ?? 0) + 1);
  const sorted = [...rows.values()].sort((a, b) => b.points - a.points || (t.config.format === 'swiss' ? b.buchholz - a.buchholz : 0) || (b.gameWins - b.gameLosses) - (a.gameWins - a.gameLosses) || b.gameWins - a.gameWins || (tieCounts.get(tieKey(a)) === 2 ? headToHead(a, b) : 0) || ids.indexOf(a.teamId) - ids.indexOf(b.teamId));
  for (const rank of t.adjustments?.ranks ?? []) {
    if (rank.group !== group) continue;
    const order = rank.teamIds.map(current);
    const positions = new Map<number, number[]>();
    sorted.forEach((row, i) => {
      if (!order.includes(row.teamId)) return;
      if (!positions.has(row.points)) positions.set(row.points, []);
      positions.get(row.points)!.push(i);
    });
    for (const indexes of positions.values()) {
      const tied = indexes.map(i => sorted[i]).sort((a,b) => order.indexOf(a.teamId) - order.indexOf(b.teamId));
      indexes.forEach((i, j) => sorted[i] = tied[j]);
    }
  }
  return sorted.map((r, i) => ({ ...r, rank: i + 1 }));
}

type SwissSeat = string | null | undefined;
/**
 * Draws one round. `fixed` lists the round's matches whose sides were already chosen by hand (null is a bye):
 * those teams leave the pool first, so nobody is drawn twice and nobody is left out.
 */
function swissPairs(t: Tournament, matches: Match[], round: number, fixed?: [SwissSeat, SwissSeat][]): { pairs: [TournamentEntry, TournamentEntry][]; repeat: boolean } {
  const current = successors(t);
  const withdrawn = new Set(t.adjustments?.withdrawn?.map(w => current(w.teamId)));
  const ranked = tournamentStandings(t, matches, undefined, round).filter(row => !withdrawn.has(row.teamId));
  const previous = matches.filter(m => m.tournament?.stage === 'swiss' && m.tournament.round < round && done(m));
  const takeBye = () => {
    const candidate = [...ranked].reverse().sort((a, b) => a.byes - b.byes)[0];
    if (candidate) ranked.splice(ranked.indexOf(candidate), 1);
    return candidate?.teamId;
  };
  const opponents = new Map<string, Set<string>>();
  for (const match of previous) {
    const a = current(match.blueTeamId), b = current(match.redTeamId);
    if (!opponents.has(a)) opponents.set(a, new Set());
    if (!opponents.has(b)) opponents.set(b, new Set());
    opponents.get(a)!.add(b);
    opponents.get(b)!.add(a);
  }
  const met = (a: string, b: string) => opponents.get(a)?.has(b) ?? false;
  if (fixed) return drawAround(fixed);
  const byeTeam = ranked.length % 2 ? takeBye() : undefined;
  let budget = 60000;
  const search = (pool: Standing[]): [string, string][] | undefined => {
    if (!pool.length) return [];
    if (--budget < 0) return undefined;
    const a = pool[0];
    const options = pool.slice(1).filter(b => !met(a.teamId, b.teamId)).sort((b, c) => Math.abs(a.points - b.points) - Math.abs(a.points - c.points) || b.rank - c.rank);
    for (const b of options) {
      const rest = search(pool.filter(r => r !== a && r !== b));
      if (rest) return [[a.teamId, b.teamId], ...rest];
    }
    return undefined;
  };
  let pairs = search(ranked), repeat = false;
  if (!pairs) {
    repeat = true; pairs = [];
    const pool = [...ranked];
    while (pool.length) {
      const a = pool.shift()!;
      pool.sort((b, c) => Number(met(a.teamId, b.teamId)) - Number(met(a.teamId, c.teamId)) || Math.abs(a.points - b.points) - Math.abs(a.points - c.points) || b.rank - c.rank);
      pairs.push([a.teamId, pool.shift()!.teamId]);
    }
  }
  const entries: [TournamentEntry, TournamentEntry][] = pairs.map(([a, b]) => [teamEntry(a), teamEntry(b)]);
  if (byeTeam) entries.push([teamEntry(byeTeam), bye()]);
  return { pairs: entries, repeat };

  function drawAround(chosen: [SwissSeat, SwissSeat][]): { pairs: [TournamentEntry, TournamentEntry][]; repeat: boolean } {
    const row = new Map(ranked.map(r => [r.teamId, r]));
    const taken = new Set(chosen.flat().filter((id): id is string => !!id).map(current));
    for (let i = ranked.length - 1; i >= 0; i--) if (taken.has(ranked[i].teamId)) ranked.splice(i, 1);
    const entry = (id: SwissSeat) => id ? teamEntry(id) : bye();
    const base = chosen.map(([a, b]) => [entry(a), entry(b)] as [TournamentEntry, TournamentEntry]);
    interface Seat { match: number; side: 0 | 1; against: string }
    const open: Seat[] = [], empty: number[] = [];
    for (const [match, pair] of chosen.entries()) {
      if (pair[0] === undefined && pair[1] === undefined) { empty.push(match); continue; }
      for (const side of [0, 1] as const) if (pair[side] === undefined) {
        const other = pair[1 - side];
        if (other) open.push({ match, side, against: current(other) });
        // Opposite a hand-picked bye sits whoever is next in line for one.
        else base[match][side] = entry(takeBye());
      }
    }
    let byes = Math.max(0, open.length + empty.length * 2 - ranked.length);
    while (byes >= 2 && empty.length) { empty.pop(); byes -= 2; }
    // Teams chosen twice leave too few seats; the lowest teams sit out and are reported.
    const pool = ranked.slice(0, open.length + empty.length * 2);
    let budget = 0;
    type Placed = [match: number, side: 0 | 1, teamId: string][];
    const closest = (points: number, rows: Standing[]) => [...rows].sort((b, c) => Math.abs(points - b.points) - Math.abs(points - c.points) || b.rank - c.rank);
    function search(seats: Seat[], free: number[], teams: Standing[], left: number, rules: { fair: boolean; rematch: boolean }): Placed | undefined {
      if (--budget < 0) return undefined;
      if (left) {
        const order = (id: string) => row.get(id) ?? { byes: 0, rank: 0 };
        const candidates: { id: string; seat?: Seat; team?: Standing }[] = [
          ...seats.map(seat => ({ id: seat.against, seat })), ...(free.length ? teams.map(team => ({ id: team.teamId, team })) : []),
        ].sort((a, b) => order(a.id).byes - order(b.id).byes || order(b.id).rank - order(a.id).rank);
        for (const c of candidates) {
          if (rules.fair && order(c.id).byes > order(candidates[0].id).byes) break;
          const next = c.seat ? search(seats.filter(s => s !== c.seat), free, teams, left - 1, rules) :
            search(seats, free.slice(0, -1), teams.filter(r => r !== c.team), left - 1, rules);
          if (next) return c.seat ? next : [[free.at(-1)!, 0, c.id], ...next];
        }
        return undefined;
      }
      if (seats.length) {
        const [seat, ...rest] = seats;
        for (const b of closest(row.get(seat.against)?.points ?? 0, teams)) {
          if (!rules.rematch && met(seat.against, b.teamId)) continue;
          const next = search(rest, free, teams.filter(r => r !== b), 0, rules);
          if (next) return [[seat.match, seat.side, b.teamId], ...next];
        }
        return undefined;
      }
      if (!teams.length) return [];
      const [a, ...others] = teams;
      for (const b of closest(a.points, others)) {
        if (!rules.rematch && met(a.teamId, b.teamId)) continue;
        const next = search([], free.slice(1), others.filter(r => r !== b), 0, rules);
        if (next) return [[free[0], 0, a.teamId], [free[0], 1, b.teamId], ...next];
      }
      return undefined;
    }
    // As in the ordinary draw, sharing out the byes comes before avoiding a rematch.
    let placed: Placed | undefined, rematch = false;
    for (const rules of [{ fair: true, rematch: false }, { fair: true, rematch: true }, { fair: false, rematch: true }]) {
      budget = 60000;
      placed = search(open, empty, pool, byes, rules);
      rematch = rules.rematch;
      if (placed) break;
    }
    for (const [match, side, id] of placed ?? []) base[match][side] = teamEntry(id);
    return { pairs: base, repeat: rematch };
  }
}

/**
 * Older versions drew a round by list position. A list reordered back then no longer matches the seat numbers,
 * so take the positions over once when they explain the saved pairs and the seat numbers do not.
 */
export function alignSwissSeats(state: BroadcastState) {
  for (const t of state.tournaments ?? []) {
    if (t.config?.format !== 'swiss') continue;
    const rows = state.schedule.filter(m => m.tournament?.tournamentId === t.id && m.tournament.stage === 'swiss');
    for (let round = 1; round <= t.config.swissRounds; round++) {
      const own = rows.filter(m => m.tournament!.round === round), seats = own.map(m => m.tournament!.blue);
      if (own.some(m => m.tournament!.override || m.tournament!.state === 'waiting') || rows.some(m => m.tournament!.round < round && !done(m))) break;
      if (seats.every((e, i) => e.kind === 'swiss' && e.slot === i * 2)) continue;
      const { pairs } = swissPairs(t, rows, round);
      const agrees = (at: (m: Match, i: number) => number) => own.every((m, i) => {
        const pair = pairs[at(m, i)]?.map(e => e.kind === 'team' ? e.teamId : '') ?? ['', ''];
        const saved = m.tournament!.sidesSwapped ? [m.redTeamId, m.blueTeamId] : [m.blueTeamId, m.redTeamId];
        return pair[0] === saved[0] && pair[1] === saved[1];
      });
      if (agrees(m => { const e = m.tournament!.blue; return e.kind === 'swiss' ? e.slot / 2 : -1; }) || !agrees((_, i) => i)) continue;
      own.forEach((m, i) => {
        m.tournament!.blue = { kind: 'swiss', round, slot: i * 2 };
        m.tournament!.red = { kind: 'swiss', round, slot: i * 2 + 1 };
      });
    }
  }
}

export function entryLabel(entry: TournamentEntry, state: Pick<BroadcastState, 'teams' | 'schedule'>): string {
  if (entry.kind === 'team') return state.teams.find(t => t.id === entry.teamId)?.name ?? '待定';
  if (entry.kind === 'bye') return '轮空';
  if (entry.kind === 'rank') return `${entry.group} 组第 ${entry.rank} 名`;
  if (entry.kind === 'swiss') return `第 ${entry.round} 轮自动配对`;
  const match = state.schedule.find(m => m.id === entry.matchId);
  return `第 ${(match?.tournament?.order ?? 0) + 1} 场${entry.kind === 'winner' ? '胜者' : '败者'}`;
}

const repeatWarning = '已采用允许重赛的配对，请核对本轮对阵';

export function pinSwiss(matches: Match[]) {
  for (const m of matches) {
    const meta = m.tournament!;
    if (meta.stage !== 'swiss' || meta.override || meta.state === 'waiting') continue;
    const entry = (id: string) => id ? teamEntry(id) : bye();
    const [blue, red] = meta.sidesSwapped ? [m.redTeamId, m.blueTeamId] : [m.blueTeamId, m.redTeamId];
    meta.override = { blue: entry(blue), red: entry(red), pinned: true };
  }
}

function deriveEvent(state: BroadcastState, t: Tournament, strict: boolean) {
  const matches = state.schedule.filter(m => m.tournament?.tournamentId === t.id);
  const byId = new Map(matches.map(m => [m.id, m]));
  const resultsByMatch = new Map<string, NonNullable<BroadcastState['gameResults']>>();
  for (const result of state.gameResults ?? []) {
    const id = resultMatchId(result);
    if (!id || !byId.has(id)) continue;
    const rows = resultsByMatch.get(id) ?? [];
    rows.push(result);
    resultsByMatch.set(id, rows);
  }
  const current = successors(t), withdrawn = new Set(t.adjustments?.withdrawn?.map(w => current(w.teamId)));
  const locked = protectedMatchIds(state, t);
  let changed = false, blocked: string | undefined;
  function conflict(message: string) {
    if (strict) throw new Error(message);
    blocked ??= message;
  }
  const groupRanks = new Map<string, Standing[] | undefined>();
  function resolve(e: TournamentEntry): string | null | undefined {
    if (e.kind === 'team') return e.teamId;
    if (e.kind === 'bye') return null;
    if (e.kind === 'swiss') return undefined;
    if (e.kind === 'rank') {
      if (!groupRanks.has(e.group)) {
        const complete = matches.every(m => m.tournament!.group !== e.group || !counts(m.tournament!) || done(m));
        groupRanks.set(e.group, complete ? tournamentStandings(t, matches, e.group) : undefined);
      }
      const ranks = groupRanks.get(e.group);
      return ranks ? ranks[e.rank - 1]?.teamId ?? null : undefined;
    }
    const source = byId.get(e.matchId);
    if (!source || !done(source)) return undefined;
    return source.tournament![e.kind === 'winner' ? 'winnerTeamId' : 'loserTeamId'] ?? null;
  }

  // A manual source can point forward in the list. Validate locked descendants
  // only once all their sources have reached the new result.
  const ordered = matches.every(m => m.tournament!.stage === 'league' && !m.tournament!.override)
    ? matches : dependencies(matches).ordered;
  interface Drawn { repeat: boolean; seat: (m: Match, side: Side, slot: number) => TournamentEntry }
  const pairings = new Map<number, Drawn | undefined>();
  const entriesOf = (m: Match) => [m.tournament!.override?.blue ?? m.tournament!.blue, m.tournament!.override?.red ?? m.tournament!.red] as const;
  /** Nothing is drawn while a hand-picked source is open: its team must not be paired a second time. */
  function drawRound(round: number): Drawn | undefined {
    const own = matches.filter(m => m.tournament!.stage === 'swiss' && m.tournament!.round === round);
    const sources = own.map(entriesOf), slots = sources.flat().flatMap(e => e.kind === 'swiss' ? [e.slot] : []);
    if (slots.length === own.length * 2 && new Set(slots).size === slots.length) {
      const { pairs, repeat } = swissPairs(t, matches, round);
      return { repeat, seat: (_, __, slot) => pairs[Math.floor(slot / 2)]?.[slot % 2] ?? bye() };
    }
    const chosen = sources.map(pair => pair.map(e => e.kind === 'swiss' ? undefined : { id: resolve(e) }));
    if (chosen.flat().some(e => e && e.id === undefined)) return undefined;
    // An exchange can move an automatic seat to another match, so these pairs belong to matches instead of slots.
    const { pairs, repeat } = swissPairs(t, matches, round, chosen.map(([a, b]) => [a?.id, b?.id]));
    return { repeat, seat: (m, side) => pairs[own.indexOf(m)][side === 'blue' ? 0 : 1] };
  }
  const roundsDone = (round: number) => matches.every(row => row.tournament!.stage !== 'swiss' || row.tournament!.round >= round || done(row));
  // A scored extra changes the table at any time, so each round is frozen as it is drawn.
  const freeze = t.config.format === 'swiss' && matches.some(m => m.tournament!.extra?.counts);
  for (const m of ordered) {
    const meta = m.tournament!;
    const left = meta.override?.blue ?? meta.blue, right = meta.override?.red ?? meta.red;
    let a = resolve(left), b = resolve(right), warning: string | undefined;
    let drawn: TournamentMatch['override'];
    if (meta.stage === 'swiss' && (left.kind === 'swiss' || right.kind === 'swiss') && roundsDone(meta.round)) {
      if (!pairings.has(meta.round)) pairings.set(meta.round, drawRound(meta.round));
      const pairing = pairings.get(meta.round);
      const blue = left.kind === 'swiss' ? pairing?.seat(m, 'blue', left.slot) : left, red = right.kind === 'swiss' ? pairing?.seat(m, 'red', right.slot) : right;
      a = blue && resolve(blue);
      b = red && resolve(red);
      // An operator may edit a later round before its other pairings exist.
      // Freeze those automatic sides as soon as the round is drawn.
      if (!pairing || !blue || !red) {
        // Still open: the round is drawn as soon as its hand-picked sources are known.
      } else if (meta.override) {
        meta.override = { blue, red, drawn: true };
        changed = true;
      } else {
        if (pairing.repeat) warning = repeatWarning;
        if (freeze && left.kind === 'swiss' && right.kind === 'swiss') drawn = { blue, red, pinned: true };
      }
    }
    if (meta.resetOf) {
      const final = byId.get(meta.resetOf)!;
      if (!done(final) || !bracketsDone(matches, done)) a = b = undefined;
      else if (!final.tournament!.winnerTeamId || current(final.tournament!.winnerTeamId) === upperFinalist(matches, final, current)) a = b = null;
    }
    if (meta.sidesSwapped) [a, b] = [b, a];
    if (a) a = current(a);
    if (b) b = current(b);
    if (a && a === b) {
      const name = t.teams.find(team => team.id === a)?.name ?? a;
      conflict(`「${m.title}」双方都是${name}，请选择不同队伍或更换来源`);
      continue;
    }
    if (locked.has(m.id)) {
      if (current(m.blueTeamId) !== (a ?? '') || current(m.redTeamId) !== (b ?? '')) {
        conflict(`「${m.title}」已经载入或记录赛果，前序修订会改变其对阵；请先处理该场结果`);
        continue;
      }
      if (a) a = m.blueTeamId;
      if (b) b = m.redTeamId;
    }
    // Frozen pairs keep their teams when an earlier round opens again, but they cannot be played before it.
    const behind = !!(meta.override?.pinned || meta.override?.drawn) && !roundsDone(meta.round);
    if (behind && locked.has(m.id)) {
      conflict(`「${m.title}」的对阵由前面轮次的赛果决定，请先完成前面的轮次，或先处理这一场的赛果`);
      continue;
    }
    if (drawn) {
      meta.override = drawn;
      changed = true;
    }
    if (meta.override?.pinned) {
      const pair = [a, b].map(id => id && current(id));
      const met = !!a && !!b && matches.some(row => row.tournament!.stage === 'swiss' && row.tournament!.round < meta.round &&
        pair.includes(current(row.blueTeamId)) && pair.includes(current(row.redTeamId)));
      warning = met ? repeatWarning : undefined;
    }
    let status: Match['status'] = 'scheduled', result: TournamentMatch['state'] = 'waiting';
    let blue = 0, red = 0, winner: string | undefined, loser: string | undefined, walkover: string | undefined;
    if (a !== undefined && b !== undefined) {
      status = 'finished';
      if (!a && !b) result = 'skipped';
      else if (!a || !b) { result = 'bye'; winner = a || b || undefined; }
      else if (!locked.has(m.id) && withdrawn.has(a) && withdrawn.has(b)) result = 'skipped';
      else {
        const target = winTarget(m.format);
        if (meta.manualResult) ({ blue, red } = meta.manualResult);
        else if (!locked.has(m.id) && (withdrawn.has(a) || withdrawn.has(b))) {
          walkover = withdrawn.has(a) ? a : b;
          if (walkover === a) red = target;
          else blue = target;
        } else {
          const results = resultsByMatch.get(m.id);
          if (results) for (const r of results) {
            if (r.winnerTeamId === a) blue++;
            if (r.winnerTeamId === b) red++;
          }
          status = results || state.match.seriesId === `live:schedule:${m.id}` && ['draft', 'live'].includes(state.phase) ? 'live' : 'scheduled';
        }
        if (Math.max(blue, red) >= target && blue !== red) {
          result = 'complete';
          winner = blue > red ? a : b;
          loser = winner === a ? b : a;
          status = 'finished';
        } else result = behind ? 'waiting' : 'ready';
      }
    }
    if (m.blueTeamId === (a ?? '') && m.redTeamId === (b ?? '') && m.blueScore === blue && m.redScore === red &&
        m.status === status && meta.state === result && meta.winnerTeamId === winner && meta.loserTeamId === loser &&
        meta.walkoverTeamId === walkover && meta.pairingWarning === warning) continue;
    changed = true;
    m.blueTeamId = a ?? ''; m.redTeamId = b ?? '';
    m.blueScore = blue; m.redScore = red;
    m.status = status; meta.state = result;
    if (winner) meta.winnerTeamId = winner; else delete meta.winnerTeamId;
    if (loser) meta.loserTeamId = loser; else delete meta.loserTeamId;
    if (walkover) meta.walkoverTeamId = walkover; else delete meta.walkoverTeamId;
    if (warning) meta.pairingWarning = warning; else delete meta.pairingWarning;
  }
  const finished = !blocked && matches.every(m => !counts(m.tournament!) || done(m));
  const status = finished ? 'finished' : matches.some(m => m.status === 'live' || m.tournament!.state === 'complete') ? 'live' : 'scheduled';
  let champion: string | undefined;
  if (finished) {
    if (['round-robin', 'swiss'].includes(t.config.format)) champion = tournamentStandings(t, matches)[0]?.teamId;
    else {
      const final = matches.filter(m => ['knockout', 'final', 'reset'].includes(m.tournament!.stage))
        .sort((a, b) => b.tournament!.order - a.tournament!.order)
        .find(m => m.tournament!.stage !== 'reset' || m.tournament!.state !== 'skipped');
      if (final?.tournament!.winnerTeamId) champion = current(final.tournament.winnerTeamId);
    }
  }
  if (t.status !== status || t.championTeamId !== champion || t.blockedReason !== blocked) changed = true;
  t.status = status;
  if (champion) t.championTeamId = champion; else delete t.championTeamId;
  if (blocked) t.blockedReason = blocked; else delete t.blockedReason;
  return changed;
}

export function advanceTournaments(state: BroadcastState, strict = false): boolean {
  let changed = false;
  for (const t of state.tournaments ?? []) {
    try {
      if (deriveEvent(state, t, strict)) changed = true;
    } catch (error) {
      if (strict) throw error;
      const reason = error instanceof Error ? error.message : '请检查本届对阵来源';
      if (reason !== t.blockedReason) changed = true;
      t.blockedReason = reason;
    }
  }
  return changed;
}

export function* roundRobinPairs(ids: string[], legs: number) {
  let ring: (string | null)[] = [...ids]; if (ring.length % 2) ring.push(null);
  const count = ring.length - 1;
  for (let leg = 0; leg < legs; leg++) for (let round = 0; round < count; round++) {
    for (let i = 0; i < ring.length / 2; i++) {
      let a = ring[i], b = ring[ring.length - 1 - i];
      if (!a || !b) continue;
      if ((round + i + leg) % 2) [a, b] = [b, a];
      yield { blue: a, red: b, round: leg * count + round + 1 };
    }
    ring = [ring[0], ring.at(-1)!, ...ring.slice(1, -1)];
  }
}
