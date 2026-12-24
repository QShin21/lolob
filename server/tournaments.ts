import { randomUUID } from 'node:crypto';
import type { BroadcastState, Match } from '../shared/types';
import type { AdjustCommand, ArrangeCommand, Tournament, TournamentConfig, TournamentReflow } from '../shared/tournament-types';
import { adjustTournament, arrangeTournament, recordEdit, type EditContext } from '../shared/tournament-arrange';
import { applySchedule, earlyMatches, planSchedule } from '../shared/tournament-schedule';
import { reserveNumbers, nextMatch } from '../shared/tournament-groups';
import { buildTournament, pinSwiss, validateTournament, winTarget } from '../shared/tournaments';
import { drawChanged, initialPairing, matchLoaded, protectedMatchIds, resultMatchId, scheduleOpen, tournamentBestOf } from '../shared/tournament-edit';
import { record, str, ValidationError } from './state';

type Input = Record<string, unknown>;
const rowsFor = (s: BroadcastState, t: Tournament) => s.schedule.filter(m => m.tournament?.tournamentId === t.id);
const matchSeries = (s: BroadcastState, m: Match) => s.mode + ':schedule:' + m.id;

function eventFor(s: BroadcastState, id: unknown) {
  const event = s.tournaments?.find(t => t.id === id);
  if (!event) throw new Error('赛事不存在');
  return event;
}

function configFor(s: BroadcastState, action: Input) {
  const config = structuredClone(record(action.config)) as unknown as TournamentConfig;
  if (!Array.isArray(config.teamIds)) throw new Error('参赛队伍格式无效');
  if (action.newTeamNames !== undefined) {
    if (!Array.isArray(action.newTeamNames) || action.newTeamNames.length > 64) throw new Error('批量战队格式无效');
    const names = action.newTeamNames.map(v => str(v, 80).trim()).filter(Boolean);
    if (new Set(names).size !== names.length) throw new Error('批量战队名称重复');
    if (s.teams.length + names.length > 256) throw new Error('战队库最多支持 256 支战队');
    names.forEach((name, i) => {
      const id = randomUUID(), seat = config.teamIds.indexOf(`new:${i}`);
      s.teams.push({ id, name, tag: name.slice(0, 12), color: '#70d7c2', players: [] });
      // `new:<i>` holds the seed position of the i-th new team, so grouping stays aligned with it.
      if (seat < 0) config.teamIds.push(id); else config.teamIds[seat] = id;
    });
  }
  validateTournament(config, s.teams);
  config.name = config.name.trim();
  if (config.format !== 'groups-knockout') delete config.grouping;
  return config;
}

function startTime(input: unknown) {
  const time = Date.parse(str(input, 60));
  if (!Number.isFinite(time)) throw new Error('开赛时间无效');
  return time;
}

function bestOf(input: unknown) {
  if (typeof input !== 'string' || !tournamentBestOf.some(value=>value===input)) throw new Error('赛制需为 BO1、BO3、BO5 或 BO7');
  return input;
}

function renameMatch(s: BroadcastState, match: Match, title: string) {
  // Keep an explicitly edited workbench title and every on-air / result snapshot.
  if (s.match.seriesId === matchSeries(s, match) && s.match.title === match.title && match.status === 'scheduled') s.match.title = title;
  match.title = title;
}

function fillLabels(s: BroadcastState, t: Tournament, rows: Match[]) {
  if (rows.every(m => m.tournament!.label)) return;
  const original = buildTournament(t.id, t.config, s.teams, t.createdAt).matches;
  for (const m of rows) {
    const meta = m.tournament!;
    meta.label ??= original[meta.order]?.tournament!.label ?? m.title.slice(t.config.name.length + 3);
  }
}

function updateConfig(s: BroadcastState, t: Tournament, action: Input, context: EditContext) {
  const before = t.config;
  const next = configFor(s, action);
  const rows = rowsFor(s, t), locked = protectedMatchIds(s, t);
  if (drawChanged(before, next)) {
    if (rows.some(m=>locked.has(m.id))) throw new Error('已有对阵载入或记录赛果。请保留赛制与种子，或复制赛事后重新编排');
    if (action.confirmRedraw !== true) throw new Error('修改赛制或种子将重新生成本届对阵，请核对预览并确认重新编排');
    const generated = buildTournament(t.id, next, s.teams, t.createdAt);
    reserveNumbers(t, rows);
    const remap = new Map<string, string>();
    for (const m of generated.matches) {
      const { id, order } = nextMatch(t);
      remap.set(m.id, id);
      m.id = id;
      m.tournament!.order = order;
    }
    for (const m of generated.matches) {
      const meta = m.tournament!;
      for (const source of [meta.blue, meta.red]) if ('matchId' in source) source.matchId = remap.get(source.matchId)!;
      if (meta.resetOf) meta.resetOf = remap.get(meta.resetOf)!;
    }
    if (s.schedule.length - rows.length + generated.matches.length > 10000) throw new Error('赛程库最多支持 10000 场对阵');
    const first = s.schedule.findIndex(m => m.tournament?.tournamentId === t.id);
    s.schedule = s.schedule.filter(m => m.tournament?.tournamentId !== t.id);
    s.schedule.splice(first < 0 ? s.schedule.length : first, 0, ...generated.matches);
    // The event identity, creation date, extra assets and correction log survive.
    t.groups = generated.tournament.groups;
    t.teams = generated.tournament.teams;
    delete t.adjustments;
    delete t.undo;
    recordEdit(t, context, 'restore', `重新编排「${before.name}」：${rows.length} 场 → ${generated.matches.length} 场，已清除人工对阵、加赛和调整`);
  } else {
    fillLabels(s, t, rows);
    const reflow = !next.schedule && !before.schedule && (Date.parse(next.startAt) !== Date.parse(before.startAt) || next.intervalMinutes !== before.intervalMinutes);
    const lastRound = Math.max(0, ...rows.filter(m => m.tournament?.stage === 'knockout').map(m => m.tournament!.round));
    let slot = 0;
    for (const m of rows) {
      const meta = m.tournament!;
      if (before.name !== next.name) renameMatch(s, m, next.name + ' · ' + (meta.customLabel ?? meta.label));
      if (locked.has(m.id)) continue;
      const final = meta.stage === 'final' || meta.stage === 'reset' || meta.stage === 'knockout' && meta.round === lastRound;
      const key = final ? 'finalBestOf' : 'bestOf';
      if (meta.stage !== 'extra' && before[key] !== next[key]) m.format = next[key];
      if (!scheduleOpen(m, locked)) continue;
      if (reflow) m.scheduledAt = new Date(Date.parse(next.startAt) + slot++ * next.intervalMinutes * 60000).toISOString();
    }
  }
  t.config = next;
}

function reflowSchedule(s: BroadcastState, t: Tournament, input: unknown, context: EditContext) {
  const options = record(input) as unknown as TournamentReflow;
  const rows = rowsFor(s, t), locked = protectedMatchIds(s, t);
  if (options.matchIds !== undefined && !Array.isArray(options.matchIds)) throw new Error('请选择本届待排场次');
  const ids = new Set(options.matchIds ?? rows.filter(m => !locked.has(m.id)).map(m => m.id));
  const selected = rows.filter(m => ids.has(m.id));
  if (ids.size !== selected.length) throw new Error('重排包含其他赛事或已删除场次，请刷新后重新选择');
  const conflict = selected.find(m => locked.has(m.id));
  if (conflict) throw new Error(`「${conflict.title}」已载入或记录赛果，请取消勾选后重排`);
  const before = earlyMatches(t, rows);
  if (options.schedule !== undefined) t.config.schedule = structuredClone(options.schedule);
  const plan = planSchedule(t, rows, { from: options.from, matchIds: ids });
  applySchedule(rows, plan);
  const early = [...earlyMatches(t, rows).keys()].find(m => !before.has(m) && !ids.has(m.id) && !locked.has(m.id));
  if (early) throw new Error(`重排后「${early.title}」会早于前序场次结束或休息不足，请把它一并选中重排`);
  recordEdit(t, context, 'restore', `按每日时段与直播台重排了 ${plan.slots.length} 场比赛`);
}

function batchSchedule(s: BroadcastState, t: Tournament, input: unknown) {
  const batch = record(input);
  if (!Array.isArray(batch.matchIds) || !batch.matchIds.length || batch.matchIds.length > 10000 ||
      new Set(batch.matchIds).size !== batch.matchIds.length) throw new Error('请选择不重复的待赛场次');
  const ids = new Set(batch.matchIds), locked = protectedMatchIds(s, t);
  const selected = rowsFor(s, t).filter(m => ids.has(m.id));
  if (selected.length !== ids.size || selected.some(m => !scheduleOpen(m, locked))) throw new Error('批量调整仅适用于本届未载入、未开赛的有效对阵');
  const start = batch.startAt !== undefined ? startTime(batch.startAt) : undefined;
  const interval = batch.intervalMinutes, shift = batch.shiftMinutes;
  if (start !== undefined || interval !== undefined) {
    if (start === undefined || typeof interval !== 'number' || !Number.isInteger(interval) || interval < 0 || interval > 10080 || shift !== undefined) throw new Error('请设置起始时间和 0–10080 分钟的间隔，不能同时平移赛程');
  }
  if (shift !== undefined && (typeof shift !== 'number' || !Number.isInteger(shift) || Math.abs(shift)>525600)) throw new Error('请填写一年内的整分钟调整量');
  if (start === undefined && !shift && batch.format === undefined && batch.venue === undefined) throw new Error('请选择要调整的项目');
  const format = batch.format === undefined ? undefined : bestOf(batch.format);
  const venue = batch.venue === undefined ? undefined : str(batch.venue, 80).trim();
  for (const [index, m] of selected.entries()) {
    if (start !== undefined) m.scheduledAt = new Date(start + index * Number(interval) * 60000).toISOString();
    if (shift !== undefined) m.scheduledAt = new Date(startTime(m.scheduledAt) + shift * 60000).toISOString();
    if (format) m.format = format;
    if (venue !== undefined) m.tournament!.venue = venue || undefined;
  }
}

function editMatch(s: BroadcastState, t: Tournament, m: Match, action: Input, context: EditContext) {
  fillLabels(s, t, rowsFor(s,t));
  const meta = m.tournament!, format = bestOf(action.format);
  const when = startTime(action.scheduledAt), locked = protectedMatchIds(s,t);
  if (when !== Date.parse(m.scheduledAt) && !scheduleOpen(m,locked)) throw new Error('已载入、已记录或轮空的场次保留原开赛时间');
  if (action.swapSides !== undefined && typeof action.swapSides !== 'boolean') throw new Error('换边选项无效');
  if ((format !== m.format || action.swapSides || action.pairing !== undefined) && !scheduleOpen(m,locked)) throw new Error('已载入或开始的对阵保留原有局数与参赛双方');
  if (action.pairing !== undefined) {
    if (!initialPairing(m) || !Array.isArray(action.pairing) || action.pairing.length !== 2 || action.swapSides) throw new Error('请在淘汰赛首轮选择两支参赛队');
    arrangeTournament(s, t, { op: 'pair', exchange: true, blue: { kind: 'team', teamId: str(action.pairing[0],80) },
      red: { kind: 'team', teamId: str(action.pairing[1],80) }, matchId: m.id }, context);
  }
  if (action.swapSides) meta.sidesSwapped = !meta.sidesSwapped || undefined;
  if (action.label !== undefined) {
    const label = str(action.label,80).trim();
    if (label !== (meta.customLabel ?? '')) {
      meta.customLabel = label || undefined;
      const title = t.config.name + ' · ' + (label || meta.label);
      renameMatch(s,m,title);
    }
  }
  if (action.venue !== undefined) meta.venue = str(action.venue,80).trim() || undefined;
  if (action.note !== undefined) meta.note = str(action.note,300).trim() || undefined;
  m.scheduledAt = new Date(when).toISOString();
  m.format = format;
}

function editResult(s: BroadcastState, t: Tournament, match: Match, action: Input) {
  const meta = match.tournament!;
  if (!['ready', 'complete'].includes(meta.state)) throw new Error('该对阵尚未确定双方');
  if (s.gameResults?.some(r => resultMatchId(r) === match.id)) throw new Error('此场已有逐局归档，请在赛后收尾中纠正单局胜方');
  if (matchLoaded(s,match)) throw new Error('此场已载入导播台，请先切换到其他对阵后再处理赛果');
  const forfeit = action.forfeit;
  if (forfeit !== undefined && forfeit !== 'blue' && forfeit !== 'red') throw new Error('请选择蓝方或红方作为弃权方');
  const supplied = action.reason === undefined ? '' : str(action.reason, 300).trim();
  if (!supplied && (forfeit || meta.manualResult || action.type === 'clear-tournament-result')) throw new Error(`「${match.title}」请填写弃权、修订或撤销原因`);
  const reason = supplied || '现场录入';
  if (meta.extra?.counts && t.config.format === 'swiss') pinSwiss(rowsFor(s,t));
  const before: [number,number] = [match.blueScore,match.redScore], at = new Date().toISOString();
  const receipt = { at, matchId: match.id, label: match.title, before, reason };
  if (action.type === 'clear-tournament-result') {
    if (!meta.manualResult) throw new Error('只能撤销人工补录的赛果');
    t.history.push({ ...receipt, after: [0,0], cleared: true });
    delete meta.manualResult;
    // Release the result lock immediately so this same pass can apply a
    // replacement or a withdrawal that was hidden by the recorded score.
    meta.state = 'ready';
    match.status = 'scheduled';
    return;
  }
  const target = winTarget(match.format);
  const blue = forfeit ? (forfeit === 'blue' ? 0 : target) : action.blueScore;
  const red = forfeit ? (forfeit === 'red' ? 0 : target) : action.redScore;
  if (typeof blue !== 'number' || typeof red !== 'number' || !Number.isInteger(blue) || !Number.isInteger(red) || Math.min(blue, red) < 0 || Math.max(blue, red) !== target || Math.min(blue, red) >= target) throw new Error(`请填写已结束的 ${match.format} 比分，胜方需达到 ${target} 胜`);
  t.history.push({ ...receipt, after: [blue,red] });
  meta.manualResult = {blue,red,reason,at,...(forfeit ? {forfeit} : {})};
}

export function applyTournamentAction(s: BroadcastState, action: Input, actor = '主机导播'): void {
  const context = { actor, at: new Date().toISOString(), newId: randomUUID };
  try {
    if (action.type === 'create-tournament') {
      if ((s.tournaments?.length ?? 0) >= 100) throw new Error('赛事库已达到 100 届，请导出归档后整理');
      const config = configFor(s,action);
      const generated = buildTournament(`event-${randomUUID()}`, config, s.teams);
      if (s.schedule.length + generated.matches.length > 10000) throw new Error('赛程库最多支持 10000 场对阵');
      s.tournaments = [...(s.tournaments ?? []), generated.tournament];
      s.schedule.push(...generated.matches);
    } else if (action.type === 'arrange-tournament' || action.type === 'adjust-tournament') {
      const event = eventFor(s,action.tournamentId);
      const command = record(action.command);
      if (action.type === 'arrange-tournament' && command.op === 'groups') fillLabels(s, event, rowsFor(s,event));
      if (action.type === 'arrange-tournament') arrangeTournament(s, event, command as ArrangeCommand, context);
      else adjustTournament(s, event, command as AdjustCommand, context);
    } else if (action.type === 'update-tournament') {
      const t = eventFor(s,action.tournamentId);
      if (action.reflow !== undefined) reflowSchedule(s,t,action.reflow,context);
      else if (action.batch !== undefined) batchSchedule(s,t,action.batch);
      else if (action.config !== undefined) updateConfig(s,t,action,context);
      else if (action.name !== undefined) {
        const name = str(action.name, 100).trim(); if (!name) throw new Error('赛事名称不能为空');
        fillLabels(s, t, rowsFor(s,t));
        for (const m of rowsFor(s,t)) renameMatch(s,m,name + m.title.slice(t.config.name.length));
        t.config.name = name;
      }
      if (action.assetIds !== undefined) {
        if (!Array.isArray(action.assetIds) || action.assetIds.length > 500 || action.assetIds.some(id => !s.assets.some(a => a.id === id))) throw new Error('请选择素材库中已上传的图片');
        t.assetIds = [...new Set(action.assetIds)] as string[];
        t.assets = structuredClone(s.assets.filter(asset => t.assetIds.includes(asset.id)));
      }
    } else if (action.type === 'archive-tournament') {
      const t = eventFor(s,action.tournamentId);
      if (typeof action.archived !== 'boolean') throw new Error('赛事归档状态无效');
      if (action.archived) t.archivedAt = new Date().toISOString();
      else delete t.archivedAt;
    } else if (action.type === 'retry-game-archive') {
      const result = s.gameResults?.find(r => r.id === action.resultId);
      if (!result?.sourceGameId) throw new Error('该记录尚无可确认的游戏对局 ID');
      result.archive ??= { sources: {} };
      for (const key of ['eog', 'details', 'timeline'] as const) if (result.archive.sources[key]?.status !== 'saved') result.archive.sources[key] = { status: 'pending', attempts: 0 };
    } else {
      const match = s.schedule.find(m => m.id === action.matchId && m.tournament);
      if (!match?.tournament) throw new Error('对阵不存在');
      const t = eventFor(s,match.tournament.tournamentId);
      if (action.type === 'reschedule-tournament-match') editMatch(s,t,match,action,context);
      else editResult(s,t,match,action);
    }
    // applyAction resolves all affected rounds in one strict pass before committing the state.
  } catch (e) { throw new ValidationError(e instanceof Error ? e.message : '赛事操作失败'); }
}
