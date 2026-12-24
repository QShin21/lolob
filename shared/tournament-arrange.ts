import type { BroadcastAction, BroadcastState, Match, Side } from './types';
import type { AdjustCommand, ArrangeCommand, Tournament, TournamentEdit, TournamentEntry, TournamentMatch, TournamentWarning } from './tournament-types';
import { advanceTournaments, entryLabel, pinSwiss } from './tournaments';
import { matchLoaded, protectedMatchIds, roundName, tournamentBestOf } from './tournament-edit';
import { currentTeamIds, dependencies, originalSide, referencedTeamIds, sourceEntry, successors } from './tournament-sources';
import { nextMatch, regroup, reserveNumbers } from './tournament-groups';
import { arrangementWarnings } from './tournament-warnings';

export { currentTeamIds, referencedTeamIds, sourceEntry, arrangementWarnings };
export interface EditContext { actor: string; at: string; newId: () => string }
export const manuallyArranged = (match: Match): boolean => !!match.tournament?.override && !match.tournament.override.pinned;

const rowsFor = (state: BroadcastState, event: Tournament) => state.schedule.filter(m => m.tournament?.tournamentId === event.id);
const sides = ['blue', 'red'] as const;
const teamName = (s: BroadcastState, id: string) => s.teams.find(team => team.id === id)?.name ?? id;
const reasonFor = (input: unknown, required: boolean) => {
  if (input === undefined && !required) return undefined;
  if (typeof input !== 'string' || input.length > 300 || required && !input.trim()) throw new Error(required ? '请填写 1–300 字调整原因' : '调整原因最多 300 字');
  return input.trim() || undefined;
};

export function recordEdit(event: Tournament, context: EditContext, op: TournamentEdit['op'], summary: string, reason?: string) {
  const edit = { id: context.newId(), actor: context.actor, at: context.at, op, summary, ...(reason ? { reason } : {}) };
  event.edits = [...(event.edits ?? []), edit].slice(-1000);
  return edit.id;
}

type Sources = Pick<TournamentMatch, 'blue' | 'red' | 'override'>;
interface Undo {
  adjustment: boolean;
  summary: string;
  sources: [string, Sources][];
  added: string[];
  removed: [number, Match][];
  guard: string[];
  /** Swiss matches whose sides were still automatic before the edit, and whether they were locked. */
  automatic: [string, TournamentMatch['override'], boolean][];
  /** Start and stage of matches this edit moved, before and after. */
  moved?: [string, [string, string | undefined], [string, string | undefined]][];
  groups?: Tournament['groups'];
  seeds?: string[];
  grouping?: number[];
  adjustments?: Tournament['adjustments'];
  newcomer?: string;
}

export function undoNeedsDirector(event: Tournament) {
  return !!(event.undo?.data as Undo | undefined)?.adjustment;
}

// Save just the fields owned by this edit. Timing, presentation and subsequent
// results remain live even when the edit is taken back after reloading.
function beginEdit(state: BroadcastState, event: Tournament, rows: Match[], locked: Set<string>, adjustment: boolean) {
  const before = new Map(rows.map(m => {
    const { blue, red, override } = m.tournament!;
    return [m.id, { blue, red, override, at: m.scheduledAt, venue: m.tournament!.venue }];
  }));
  const positions = new Map(state.schedule.map((m, i) => [m.id, i]));
  const priorGroups = event.groups, priorSeeds = event.config.teamIds, grouping = event.config.grouping;
  const adjustments = adjustment ? structuredClone(event.adjustments) : undefined;
  const ids = new Set(event.teams.map(team => team.id));
  return (ctx: EditContext, op: TournamentEdit['op'], summary: string, reason?: string, affected?: string) => {
    if (state.schedule.length > 10000) throw new Error('赛程库最多支持 10000 场对阵');
    const after = rowsFor(state, event);
    dependencies(after);
    const data: Undo = { adjustment, summary, sources: [], added: [], removed: [], guard: [],
      automatic: rows.flatMap(m => {
        const old = before.get(m.id)!.override;
        // An exchange can leave a seat of the draw as a hand-picked source; it is filled like any other.
        const chosen = (e?: TournamentEntry) => !!e && e.kind !== 'swiss';
        return m.tournament!.stage === 'swiss' && !(chosen(old?.blue) && chosen(old?.red)) ? [[m.id, old, locked.has(m.id)]] : [];
      }) };
    if (priorGroups !== event.groups) data.groups = priorGroups;
    if (priorSeeds !== event.config.teamIds) { data.seeds = priorSeeds; data.grouping = grouping; }
    if (adjustment) {
      data.adjustments = adjustments;
      data.newcomer = event.teams.find(team => !ids.has(team.id))?.id;
    }
    const retained = new Set(after.map(m => m.id));
    for (const m of rows) if (!retained.has(m.id)) data.removed.push([positions.get(m.id)!, m]);
    for (const m of after) {
      const old = before.get(m.id), meta = m.tournament!;
      if (!old) { data.added.push(m.id); data.guard.push(m.id); continue; }
      const changed = old.blue !== meta.blue || old.red !== meta.red || old.override !== meta.override;
      if (changed) data.sources.push([m.id, { blue: old.blue, red: old.red, override: old.override }]);
      if (old.at !== m.scheduledAt || old.venue !== meta.venue) (data.moved ??= []).push([m.id, [old.at, old.venue], [m.scheduledAt, meta.venue]]);
      if (!locked.has(m.id) && (changed || affected && [m.blueTeamId, m.redTeamId].includes(affected))) data.guard.push(m.id);
    }
    event.undo = { editId: recordEdit(event, ctx, op, summary, reason), data };
  };
}

function undo(state: BroadcastState, event: Tournament, locked: Set<string>, context: EditContext) {
  const data = event.undo?.data as Undo | undefined;
  if (!data) throw new Error('没有可撤销的改动');
  const rows = new Map(rowsFor(state, event).map(m => [m.id, m]));
  for (const id of data.guard) if (locked.has(id)) throw new Error(`「${rows.get(id)?.title ?? id}」已载入或记录赛果，请先处理该场再撤销`);
  if (data.groups) event.groups = data.groups;
  if (data.seeds) {
    event.config.teamIds = data.seeds;
    if (data.grouping) event.config.grouping = data.grouping;
    else delete event.config.grouping;
  }
  if (data.adjustment) {
    if (data.adjustments) event.adjustments = data.adjustments;
    else delete event.adjustments;
    if (data.newcomer) event.teams = event.teams.filter(team => team.id !== data.newcomer);
  }
  for (const [id, sources] of data.sources) {
    const meta = rows.get(id)?.tournament;
    if (!meta) throw new Error('对阵已重新编排，无法撤销');
    meta.blue = sources.blue;
    meta.red = sources.red;
    if (sources.override) meta.override = sources.override;
    else delete meta.override;
  }
  // A time or stage chosen since then stays.
  for (const [id, before, after] of data.moved ?? []) {
    const m = rows.get(id);
    if (m?.scheduledAt === after[0]) m.scheduledAt = before[0];
    // Saved files hold null where there was no stage.
    if (!m || (m.tournament!.venue ?? null) !== (after[1] ?? null)) continue;
    if (before[1]) m.tournament!.venue = before[1]; else delete m.tournament!.venue;
  }
  // Deriving the edit may have drawn or frozen a Swiss round. Let go of it, unless the round has been played since.
  const automatic = data.automatic.filter(([id]) => rows.has(id));
  const played = new Set(automatic.filter(([id,, before]) => !before && locked.has(id)).map(([id]) => rows.get(id)!.tournament!.round));
  for (const [id, override] of automatic) {
    const meta = rows.get(id)!.tournament!;
    if (played.has(meta.round)) continue;
    if (override) meta.override = override;
    else delete meta.override;
  }
  const added = new Set(data.added);
  state.schedule = state.schedule.filter(m => !added.has(m.id));
  for (const [index, match] of data.removed) {
    const label = match.tournament!.customLabel ?? match.tournament!.label;
    if (label) match.title = event.config.name + ' · ' + label;
    state.schedule.splice(index, 0, match);
  }
  delete event.undo;
  recordEdit(event, context, 'undo', '撤销：' + data.summary);
}

function validateEntry(event: Tournament, rows: Match[], entry: TournamentEntry, allowBye: boolean): TournamentEntry {
  switch (entry?.kind) {
    case 'bye':
      if (allowBye) return { kind: 'bye' };
      break;
    case 'team':
      if (!currentTeamIds(event).includes(entry.teamId)) throw new Error('请选择本届现任参赛队伍');
      return { kind: 'team', teamId: entry.teamId };
    case 'rank': {
      const group = event.groups.find(g => g.id === entry.group);
      if (!group || !Number.isInteger(entry.rank) || entry.rank < 1 || entry.rank > group.teamIds.length) throw new Error('请选择有效的小组和组内名次');
      return { kind: 'rank', group: entry.group, rank: entry.rank };
    }
    case 'winner': case 'loser':
      if (!rows.some(m => m.id === entry.matchId)) throw new Error('来源场次不存在，请选择本届对阵');
      return { kind: entry.kind, matchId: entry.matchId };
  }
  throw new Error('请选择有效的战队或对阵来源');
}

function checkSides(m: Match) {
  const a = sourceEntry(m, 'blue'), b = sourceEntry(m, 'red');
  if (a.kind === b.kind && JSON.stringify(a) === JSON.stringify(b)) throw new Error(`「${m.title}」两侧来源相同，请选择不同的战队或来源`);
}

function requireOpen(m: Match, locked: Set<string>) {
  if (locked.has(m.id)) throw new Error(`「${m.title}」已载入或记录赛果，请先处理该场再调整对阵`);
}

function describe(s: BroadcastState, m: Match) {
  return sides.map(side => entryLabel(sourceEntry(m, side), s)).join(' 对 ');
}

/** Matches a team can be exchanged with: the same round, and the same group in a group stage. Extra matches stand alone. */
export function pairingPeers(rows: Match[], m: Match) {
  const meta = m.tournament!;
  if (meta.stage === 'extra') return [m];
  return rows.filter(row => row.tournament!.stage === meta.stage && row.tournament!.round === meta.round &&
    (meta.stage !== 'group' || row.tournament!.group === meta.group));
}

function pair(state: BroadcastState, event: Tournament, rows: Match[], m: Match, command: Extract<ArrangeCommand, {op:'pair'}>, locked: Set<string>) {
  const meta = m.tournament!;
  if (command.blue === undefined && command.red === undefined || command.exchange !== undefined && typeof command.exchange !== 'boolean') throw new Error('请选择要改动的一侧并核对互换选项');
  const peers = pairingPeers(rows, m);
  const before = new Map<Match, string>();
  const remember = (row: Match) => {
    if (!before.has(row)) before.set(row, sides.map(side => teamName(state, row[`${side}TeamId`]) || entryLabel(sourceEntry(row, side), state)).join(' 对 '));
  };
  remember(m);
  if (meta.stage === 'swiss') {
    pinSwiss(peers);
    for (const row of peers) {
      const info = row.tournament!;
      if (info.override?.pinned) info.override = { blue: info.override.blue, red: info.override.red, drawn: true };
      else info.override ??= {};
    }
  }
  const set = (row: Match, side: Side, value: TournamentEntry | null) => {
    const info = row.tournament!, key = originalSide(row, side);
    const override = { ...info.override };
    if (value) override[key] = value;
    else delete override[key];
    if (override.blue || override.red || info.stage === 'swiss') info.override = override;
    else delete info.override;
  };
  const displaced = sides.map(side => {
    const id = m[`${side}TeamId`];
    return id ? { kind: 'team' as const, teamId: id } : sourceEntry(m, side);
  });
  const inputs = sides.map(side => {
    const value = command[side];
    return value == null ? value : validateEntry(event, rows, value, true);
  });
  for (const [i, side] of sides.entries()) {
    const input = inputs[i];
    if (input === undefined) continue;
    if (command.exchange && input?.kind === 'team' && ![m.blueTeamId, m.redTeamId].includes(input.teamId)) {
      const others = peers.filter(row => row !== m && [row.blueTeamId, row.redTeamId].includes(input.teamId));
      const other = others.find(row => !locked.has(row.id)) ?? others[0];
      if (other) {
        if (locked.has(other.id)) throw new Error(`交换的另一场「${other.title}」已载入或记录赛果，请先处理该场`);
        remember(other);
        // A vs B → B vs C is a three-way exchange. C's old slot needs A.
        const opposite = inputs[1 - i];
        const outgoing = opposite?.kind === 'team' && opposite.teamId === m[`${side}TeamId`] ? 1 - i : i;
        set(other, other.blueTeamId === input.teamId ? 'blue' : 'red', displaced[outgoing]);
      }
    }
    set(m, side, input);
  }
  return [...before].map(([row, previous]) => {
    checkSides(row);
    return `${roundName(row)}：${previous} → ${describe(state, row)}`;
  }).join('；');
}

export function arrangeTournament(state: BroadcastState, event: Tournament, command: ArrangeCommand, context: EditContext): void {
  const rows = rowsFor(state, event), locked = protectedMatchIds(state, event);
  if (command?.op === 'undo') return undo(state, event, locked, context);
  if (!command) throw new Error('请选择对阵调整方式');
  const reason = reasonFor(command.reason, command.op === 'add-match');
  const finish = beginEdit(state, event, rows, locked, false);
  const target = (id: string) => {
    const match = rows.find(m => m.id === id);
    if (!match) throw new Error('对阵不存在，请选择本届场次');
    requireOpen(match, locked);
    return match;
  };
  let summary: string;
  switch (command.op) {
    case 'pair':
      summary = pair(state, event, rows, target(command.matchId), command, locked);
      break;
    case 'restore': {
      if (!Array.isArray(command.matchIds) || !command.matchIds.length) throw new Error('请选择要恢复自动对阵的场次');
      const selected = new Set(command.matchIds.map(target));
      for (const row of selected) if (row.tournament!.stage === 'swiss') {
        for (const peer of rows) if (peer.tournament!.stage === 'swiss' && peer.tournament!.round === row.tournament!.round) selected.add(peer);
      }
      summary = [...selected].map(row => {
        requireOpen(row, locked);
        const before = describe(state, row);
        delete row.tournament!.override;
        checkSides(row);
        return `${roundName(row)}：${before} → 自动（${describe(state, row)}）`;
      }).join('；');
      break;
    }
    case 'groups':
      summary = regroup(state, event, rows, command.groups, locked);
      break;
    case 'add-match': {
      const { label, group, counts, format, venue, scheduledAt } = command;
      if (typeof label !== 'string' || !label.trim() || label.length > 80) throw new Error('请填写 1–80 字加赛名称');
      if (!tournamentBestOf.includes(format) || typeof scheduledAt !== 'string' || !Number.isFinite(Date.parse(scheduledAt)) ||
          typeof counts !== 'boolean' || venue !== undefined && (typeof venue !== 'string' || venue.length > 80)) throw new Error('请核对加赛局数、开赛时间、计分方式及直播台名称');
      if (group !== undefined && !event.groups.some(g => g.id === group)) throw new Error('请选择本届有效的小组');
      if (counts && !group && !['round-robin', 'swiss'].includes(event.config.format)) throw new Error('计分加赛仅适用于循环赛、瑞士轮或指定小组，请选择小组或关闭计分');
      const blue = validateEntry(event, rows, command.blue, false), red = validateEntry(event, rows, command.red, false);
      if (counts) pinSwiss(rows);
      reserveNumbers(event, rows);
      const { id, order } = nextMatch(event);
      const m: Match = {
        id, title: `${event.config.name} · ${label.trim()}`, format, scheduledAt: new Date(scheduledAt).toISOString(),
        status: 'scheduled', blueTeamId: '', redTeamId: '', blueScore: 0, redScore: 0,
        tournament: { tournamentId: event.id, stage: 'extra', round: 0, order, label: label.trim(), blue, red, state: 'waiting',
          extra: { counts }, ...(group ? { group } : {}), ...(venue?.trim() ? { venue: venue.trim() } : {}) },
      };
      checkSides(m);
      state.schedule.push(m);
      summary = `新增${counts ? '计分' : '不计分'}加赛「${m.title}」：${describe(state, m)}`;
      break;
    }
    case 'remove-match': {
      const m = target(command.matchId);
      if (m.tournament!.stage !== 'extra') throw new Error('只能删除未开打的加赛');
      const ref = rows.find(row => {
        const info = row.tournament!;
        return [info.blue, info.red, info.override?.blue, info.override?.red].some(e => e && 'matchId' in e && e.matchId === m.id);
      });
      if (ref) throw new Error(`「${ref.title}」仍引用「${m.title}」，请先更换来源`);
      if (m.tournament!.extra?.counts) pinSwiss(rows);
      reserveNumbers(event, rows);
      state.schedule = state.schedule.filter(row => row !== m);
      summary = `删除加赛「${m.title}」：${describe(state, m)}`;
      break;
    }
    default: throw new Error('请选择已支持的对阵调整方式');
  }
  finish(context, command.op, summary, reason);
}

export function adjustTournament(state: BroadcastState, event: Tournament, command: AdjustCommand, context: EditContext): void {
  if (!command) throw new Error('请选择赛事调整方式');
  const reason = reasonFor(command.reason, !['remove-points', 'clear-rank'].includes(command.op));
  const rows = rowsFor(state, event), locked = protectedMatchIds(state, event);
  const finish = beginEdit(state, event, rows, locked, true);
  const current = successors(event), active = currentTeamIds(event);
  const name = (id: string) => teamName(state, current(id));
  const hasTable = ['round-robin', 'swiss', 'groups-knockout'].includes(event.config.format);
  const changes = event.adjustments ??= {};
  const at = context.at;
  if (event.config.format === 'swiss') pinSwiss(rows);
  let summary: string, affected: string | undefined;
  switch (command.op) {
    case 'replace-team': case 'withdraw-team': case 'reinstate-team': {
      const id = command.teamId;
      if (!active.includes(id)) throw new Error('请选择本届现任参赛队伍');
      affected = id;
      const playing = rows.find(m => (m.status === 'live' || matchLoaded(state, m)) && [m.blueTeamId, m.redTeamId].includes(id));
      if (command.op !== 'reinstate-team' && playing) throw new Error(`${name(id)}正在「${playing.title}」比赛或已载入，请先处理该场`);
      const withdrawn = changes.withdrawn ?? [];
      const absent = withdrawn.some(w => current(w.teamId) === id);
      if (command.op === 'replace-team') {
        const team = state.teams.find(team => team.id === command.withTeamId);
        if (!team || referencedTeamIds(event, rows).includes(team.id)) throw new Error('请从战队库选择本届从未参赛的新战队');
        summary = `换队：${name(id)} → ${team.name}`;
        (changes.replacements ??= []).push({ from: id, to: team.id, at, reason: reason! });
        event.teams.push(structuredClone(team));
        event.groups = event.groups.map(g => ({ ...g, teamIds: g.teamIds.map(t => t === id ? team.id : t) }));
        if (absent) changes.withdrawn = withdrawn.filter(w => current(w.teamId) !== id);
      } else if (command.op === 'withdraw-team') {
        if (absent) throw new Error(`${name(id)}已退赛，请选择其他参赛队伍`);
        if (active.length - withdrawn.length <= 2) throw new Error('退赛后至少需保留两支参赛队伍，请先恢复其他队伍参赛');
        changes.withdrawn = [...withdrawn, { teamId: id, at, reason: reason! }];
        summary = `${name(id)}：参赛 → 退赛`;
      } else {
        if (!absent) throw new Error(`${name(id)}仍在参赛，请选择已退赛队伍`);
        changes.withdrawn = withdrawn.filter(w => current(w.teamId) !== id);
        summary = `${name(id)}：退赛 → 恢复参赛`;
      }
      break;
    }
    case 'points': {
      const { teamId, points } = command;
      if (!hasTable || !active.includes(teamId)) throw new Error('请选择积分表内的参赛队伍');
      if (!Number.isInteger(points) || !points || Math.abs(points) > 99) throw new Error('请填写 -99 至 99 的非零整数分值');
      const edits = changes.points ??= [];
      const total = edits.filter(p => current(p.teamId) === teamId).reduce((sum, p) => sum + p.points, 0);
      edits.push({ id: context.newId(), teamId, points, at, reason: reason! });
      summary = `${name(teamId)}人工加减分：${total} → ${total + points}`;
      break;
    }
    case 'remove-points': {
      const edit = changes.points?.find(e => e.id === command.id);
      if (!edit) throw new Error('找不到该条加减分记录，请刷新积分表');
      changes.points = changes.points!.filter(e => e !== edit);
      summary = `${name(edit.teamId)}：取消人工调整 ${edit.points} 分`;
      break;
    }
    case 'rank': {
      const { teamIds } = command;
      const group = command.group === undefined && Array.isArray(teamIds)
        ? event.groups.find(g => g.teamIds.includes(teamIds[0]))?.id : command.group;
      const scope = event.groups.length ? event.groups.find(g => g.id === group)?.teamIds : group === undefined ? active : undefined;
      if (!hasTable || !scope || !Array.isArray(teamIds) || teamIds.length < 2 || new Set(teamIds).size !== teamIds.length ||
          teamIds.some(id => !scope.includes(id))) throw new Error('请从同一积分表中选择至少两支不同的战队');
      const prior = changes.ranks ?? [];
      const replaced = prior.filter(e => e.group === group && e.teamIds.some(id => teamIds.includes(current(id))));
      changes.ranks = prior.filter(e => !replaced.includes(e));
      changes.ranks.push({ id: context.newId(), ...(group ? { group } : {}), teamIds: [...teamIds], at, reason: reason! });
      summary = `${group ? group + ' 组' : ''}同分排名：${replaced.map(e => e.teamIds.map(name).join('、')).join(' / ') || '自动'} → ${teamIds.map(name).join('、')}`;
      break;
    }
    case 'clear-rank': {
      const edit = changes.ranks?.find(e => e.id === command.id);
      if (!edit) throw new Error('找不到指定名次记录，请刷新积分表');
      changes.ranks = changes.ranks!.filter(e => e !== edit);
      summary = `同分排名：${edit.teamIds.map(name).join('、')} → 自动`;
      break;
    }
    default: throw new Error('请选择已支持的赛事调整方式');
  }
  finish(context, command.op, summary, reason, affected);
}

export interface ArrangementPreview {
  error?: string;
  changes: { matchId: string; title: string; kind: 'changed' | 'added' | 'removed'; before?: [string, string]; after?: [string, string]; /** Start before and after, when the match has to move. */ moved?: [string, string] }[];
  warnings: TournamentWarning[];
}

export function previewArrangement(state: BroadcastState, action: Extract<BroadcastAction, { type: 'arrange-tournament' | 'adjust-tournament' }>): ArrangementPreview {
  try {
    const event = state.tournaments?.find(e => e.id === action.tournamentId);
    if (!event) throw new Error('赛事不存在，请刷新后重试');
    const original = rowsFor(state, event);
    const copy = structuredClone(event);
    const draft = { ...state, tournaments: [copy], schedule: structuredClone(original) };
    const ctx = { at: event.createdAt, actor: '预览', newId: () => 'preview' };
    if (action.type === 'arrange-tournament') arrangeTournament(draft, copy, action.command, ctx);
    else adjustTournament(draft, copy, action.command, ctx);
    if (draft.schedule.length + state.schedule.length - original.length > 10000) throw new Error('赛程库最多支持 10000 场对阵');
    advanceTournaments(draft, true);
    const prior = new Set(arrangementWarnings(state, event).map(w => JSON.stringify(w)));
    const warnings = arrangementWarnings(draft, copy).filter(w => !prior.has(JSON.stringify(w)));
    const changes: ArrangementPreview['changes'] = [];
    const before = new Map(original.map(m => [m.id, m]));
    const pair = (m: Match): [string, string] => [m.blueTeamId, m.redTeamId];
    for (const m of draft.schedule) {
      const old = before.get(m.id);
      const item = { matchId: m.id, title: m.title, after: pair(m) }, moved = old && old.scheduledAt !== m.scheduledAt && { moved: [old.scheduledAt, m.scheduledAt] as [string, string] };
      if (!old) changes.push({ ...item, kind: 'added' });
      else if (moved || old.blueTeamId !== m.blueTeamId || old.redTeamId !== m.redTeamId || old.tournament!.state !== m.tournament!.state ||
          (manuallyArranged(old) || manuallyArranged(m)) && JSON.stringify(old.tournament!.override) !== JSON.stringify(m.tournament!.override)) {
        changes.push({ ...item, kind: 'changed', before: pair(old), ...moved });
      }
      before.delete(m.id);
    }
    for (const old of before.values()) changes.push({ matchId: old.id, title: old.title, kind: 'removed', before: pair(old) });
    return { changes, warnings };
  } catch (error) {
    return { error: error instanceof Error ? error.message : '无法预览对阵，请核对参数', changes: [], warnings: [] };
  }
}
