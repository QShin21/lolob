import type { BroadcastState, Match } from './types';
import type { Tournament } from './tournament-types';
import { roundRobinPairs } from './tournaments';
import { successors } from './tournament-sources';
import { applySchedule, earlyMatches, planSchedule, settleFollowers } from './tournament-schedule';

export function reserveNumbers(event: Tournament, matches: Match[]) {
  event.lastMatchNumber = Math.max(event.lastMatchNumber ?? 0, ...matches.map(m => m.tournament!.order + 1));
}

export function nextMatch(event: Tournament) {
  const number = event.lastMatchNumber = (event.lastMatchNumber ?? 0) + 1;
  return { id: `${event.id}-m${number}`, order: number - 1 };
}

export function regroup(state: BroadcastState, event: Tournament, rows: Match[], groups: Tournament['groups'], locked: Set<string>) {
  const { config } = event, current = successors(event);
  if (config.format !== 'groups-knockout' || !Array.isArray(groups) || groups.length !== event.groups.length ||
      !event.groups.every(g => groups.some(next => next?.id === g.id))) throw new Error('请提交本届全部小组，保留原有组名');
  for (const g of groups) {
    if (!Array.isArray(g.teamIds) || g.teamIds.length < Math.max(2, config.advancePerGroup)) throw new Error(`${g.id} 组至少需要 ${Math.max(2, config.advancePerGroup)} 支战队，请重新分组`);
  }
  const ids = groups.flatMap(g => g.teamIds);
  const seeds = new Map(config.teamIds.map(id => [current(id), id]));
  if (ids.length !== seeds.size || new Set(ids).size !== ids.length || ids.some(id => !seeds.has(id))) throw new Error('每支现任战队只能分入一个小组，请核对完整名单');

  reserveNumbers(event, rows);
  const early = new Set(earlyMatches(event, rows).keys());
  const removed = new Set<string>(), added = new Set<string>();
  const updated = event.groups.map(g => ({ id: g.id, teamIds: [...groups.find(next => next.id === g.id)!.teamIds] }));
  const name = (id: string) => state.teams.find(team => team.id === id)?.name ?? id;
  const descriptions: string[] = [];
  for (const [index, group] of updated.entries()) {
    const before = event.groups[index].teamIds.map(current);
    const after = group.teamIds;
    if (before.length === after.length && before.every((team, i) => team === after[i])) continue;
    descriptions.push(`${group.id} 组：${before.map(name).join('、')} → ${after.map(name).join('、')}`);
    const all = rows.filter(m => m.tournament!.group === group.id);
    const matches = all.filter(m => m.tournament!.stage === 'group');
    const outgoing = before.filter(id => !after.includes(id));
    const incoming = after.filter(id => !before.includes(id));
    for (const id of outgoing) {
      const played = all.find(m => locked.has(m.id) && [current(m.blueTeamId), current(m.redTeamId)].includes(id));
      if (played) throw new Error(`${name(id)}在「${played.title}」已载入或记录赛果，请先处理该场再移组`);
    }
    if (!outgoing.length && !incoming.length) continue;
    const substitute = (id: string) => incoming[outgoing.indexOf(id)] ?? id;
    const missing = [...roundRobinPairs(after, config.legs)];
    const unused: Match[] = [];
    // Reserve intact fixtures before assigning any vacated slot. The generated
    // orientation is only a preference; a retained match may have swapped sides.
    const pairIndex = (a: string, b: string) => {
      const direct = missing.findIndex(p => p.blue === a && p.red === b);
      return direct >= 0 ? direct : missing.findIndex(p => p.red === a && p.blue === b);
    };
    for (const m of matches) {
      const i = pairIndex(current(m.blueTeamId), current(m.redTeamId));
      if (i >= 0) {
        missing.splice(i, 1);
        // The pairing in force becomes the automatic one, so restoring it later stays within this group.
        // A side that follows another match keeps doing so, and played matches keep their record.
        const meta = m.tournament!, [a, b] = meta.sidesSwapped ? [m.redTeamId, m.blueTeamId] : [m.blueTeamId, m.redTeamId];
        if (meta.override) {
          const follows = [meta.override.blue, meta.override.red].some(e => e && e.kind !== 'team');
          meta.blue = { kind: 'team', teamId: a };
          meta.red = { kind: 'team', teamId: b };
          if (!follows && !locked.has(m.id)) delete meta.override;
        }
      } else if (!locked.has(m.id)) unused.push(m);
    }
    for (const m of unused) {
      const meta = m.tournament!;
      let a = substitute(current(m.blueTeamId)), b = substitute(current(m.redTeamId));
      let i = pairIndex(a, b);
      if (i < 0) {
        i = missing.findIndex(p => [a,b].includes(p.blue) || [a,b].includes(p.red));
        if (i < 0) i = 0;
        if (!missing[i]) { removed.add(m.id); continue; }
        ({ blue: a, red: b } = missing[i]);
      }
      missing.splice(i, 1);
      if (meta.sidesSwapped) [a,b] = [b,a];
      meta.blue = { kind: 'team', teamId: a };
      meta.red = { kind: 'team', teamId: b };
      delete meta.override;
      m.blueTeamId = meta.sidesSwapped ? b : a;
      m.redTeamId = meta.sidesSwapped ? a : b;
    }
    const occupied = new Map<number, Set<string>>();
    function reserveRound(round: number, a: string, b: string) {
      if (!occupied.has(round)) occupied.set(round, new Set());
      occupied.get(round)!.add(a).add(b);
    }
    for (const m of matches) {
      if (!removed.has(m.id)) reserveRound(m.tournament!.round, current(m.blueTeamId), current(m.redTeamId));
    }
    let last = Math.max(...matches.map(m => Date.parse(m.scheduledAt)));
    for (const { blue, red, round: preferred } of missing) {
      let round = preferred;
      if (occupied.get(round)?.has(blue) || occupied.get(round)?.has(red)) {
        round = 1;
        while (occupied.get(round)?.has(blue) || occupied.get(round)?.has(red)) round++;
      }
      reserveRound(round, blue, red);
      const { id, order } = nextMatch(event);
      const label = `${group.id} 组 · 第 ${round} 轮`;
      last += config.intervalMinutes * 60000;
      state.schedule.push({
        id, title: `${config.name} · ${label}`, blueTeamId: blue, redTeamId: red,
        blueScore: 0, redScore: 0, status: 'scheduled', format: config.bestOf, scheduledAt: new Date(last).toISOString(),
        tournament: { tournamentId: event.id, stage: 'group', group: group.id, label, order, round, state: 'ready',
          blue: { kind: 'team', teamId: blue }, red: { kind: 'team', teamId: red } },
      });
      added.add(id);
    }
  }
  state.schedule = state.schedule.filter(m => !removed.has(m.id));
  event.groups = updated;
  for (const m of rows) {
    const { blue, red, override } = m.tournament!;
    for (const e of [blue, red, override?.blue, override?.red]) {
      const size = e?.kind === 'rank' ? updated.find(g => g.id === e.group)?.teamIds.length ?? 0 : 0;
      if (e?.kind === 'rank' && e.rank > size) throw new Error(`「${m.title}」需要 ${e.group} 组第 ${e.rank} 名，调整后该组只有 ${size} 队。请先更换这一场的来源`);
    }
  }
  // Keep seed IDs (including predecessors) while encoding the new within-group
  // ordering in the sequence consumed by buildTournament.
  const positions = updated.map(() => 0);
  config.grouping = config.teamIds.map(id => updated.findIndex(g => g.teamIds.includes(current(id))));
  config.teamIds = config.grouping.map(g => seeds.get(updated[g].teamIds[positions[g]++])!);
  if (added.size) {
    const all = state.schedule.filter(m => m.tournament?.tournamentId === event.id);
    if (config.schedule) applySchedule(all, planSchedule(event, all, { from: config.startAt, matchIds: added }));
    // The knockout has to wait for the longer group stage.
    settleFollowers(event, all, added, locked, early);
  }
  return descriptions.join('；') || '小组名单与种子顺序保持不变';
}
