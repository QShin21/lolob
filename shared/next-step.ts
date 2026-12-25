import type { BroadcastState, ControlSeat, Match } from './types';
import { pendingContent } from './presentation';
import { checkValid, programState } from './production';
import { currentGameResult, gameResultAwaitingTerminalSample } from './game-results';
import { automation, sidesConfirmed } from './automation';
import { parseRiotId } from './player-identity';

/** The few engine facts a next step depends on. `undefined` means they have not been read yet. */
export interface EngineFacts { mode: 'embedded' | 'external'; available: boolean; running: boolean; connected: boolean; streamActive: boolean; virtualCamActive?: boolean | null; companionAudio?: { active: boolean } }
export type NextAction =
  | { do: 'claim' | 'start-engine' | 'quick-match' | 'readiness' | 'next-game' | 'accept-final' | 'swap-sides' | 'take' | 'manage' }
  | { do: 'open'; section: 'video' | 'output' | 'data' | 'audio' }
  | { do: 'adopt'; teamId: string }
  | { do: 'winner'; side: 'blue' | 'red' }
  | { do: 'load-match'; matchId: string };
export interface NextStep { id: string; tone: 'todo' | 'wait' | 'ok' | 'alert'; title: string; detail: string; actions: (NextAction & { label: string })[] }

export const matchUnset = (s: BroadcastState) => (['blue', 'red'] as const).every(side => {
  const team = s.teams.find(t => t.id === s.match[`${side}TeamId`]);
  return !team || team.id === side && team.name === (side === 'blue' ? '蓝方' : '红方') && !team.players.length;
});
export const outputActive = (engine?: EngineFacts | null) => !!engine?.connected && (engine.streamActive || !!engine.virtualCamActive || !!engine.companionAudio?.active);
/** The next row a person would load: the earliest open one that both teams have reached. */
export const upcomingMatch = (s: BroadcastState): Match | undefined => s.schedule
  .filter(m => m.status === 'scheduled' && s.match.seriesId !== `${s.mode}:schedule:${m.id}` && (!m.tournament || m.tournament.state === 'ready' && !m.tournament.manualResult && !m.tournament.walkoverTeamId))
  .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))[0];
const teamName = (s: BroadcastState, side: 'blue' | 'red') => s.teams.find(t => t.id === s.match[`${side}TeamId`])?.name ?? (side === 'blue' ? '蓝方' : '红方');
/** Ten readable accounts in the game that neither roster knows yet. */
export function rosterMissing(s: BroadcastState): boolean {
  return !s.awaitingNextGame && !currentGameResult(s) && s.players.length === 10 && s.players.every(p => parseRiotId(p.id.replace(/^(live|lcu)-/, '')))
    && (['blue', 'red'] as const).every(side => s.players.filter(p => p.team === side).length === 5)
    && s.players.filter(p => !p.registeredPlayerId).length >= 5;
}

/** Exactly one thing to do next, in the order a broadcast needs it. Rules live here so the bar and its tests agree. */
export function nextStep(s: BroadcastState, view: { seat?: ControlSeat; connected?: boolean; host: boolean; engine?: EngineFacts | null }, now = Date.now()): NextStep {
  const p = s.production, { engine } = view, step = (id: string, tone: NextStep['tone'], title: string, detail: string, actions: NextStep['actions'] = []): NextStep => ({ id, tone, title, detail, actions });
  if (view.connected === false || !view.seat) return step('sync', 'wait', '正在同步', '连接恢复后显示下一步');
  if (view.seat.role !== 'director') return step('guest', 'ok', '协作席位已就绪', `节目由 ${p?.control?.name ?? '主导播'} 控制`);
  if (p?.control?.owner !== view.seat.id) return step('claim', 'todo', '接管节目控制', `当前由 ${p?.control?.name ?? '其他席位'} 控制，接管后才能切换节目`, [{ do: 'claim', label: '接管控制' }]);

  const obs = s.connections.obs.status === 'connected';
  if (!obs) {
    if (engine && engine.mode === 'embedded' && !engine.available) return step('engine-missing', 'alert', '找不到直播引擎', '请使用观澜 Windows 桌面版，或改用已安装的 OBS', [{ do: 'open', section: 'video', label: '画面设置' }]);
    if (engine?.mode === 'external') return step('engine', 'todo', '连接外部 OBS', '连接后才能输出画面', [{ do: 'open', section: 'video', label: '去连接' }]);
    if (s.connections.obs.status === 'connecting' || engine?.running) return step('engine-starting', 'wait', '直播引擎启动中', '画面与声音来源会自动配置');
    return step('engine', 'todo', '启动直播引擎', '画面、声音和 HUD 会自动配置好', view.host ? [{ do: 'start-engine', label: '启动引擎' }] : []);
  }
  if (p?.application?.status === 'failed') return step('take-failed', 'alert', '上次切换未完成', p.application.detail || '节目保持原画面，请核对后重试', [{ do: 'take', label: '重新切入' }]);

  const result = currentGameResult(s);
  if (result) {
    if (!result.winner) return step('winner', 'todo', `第 ${result.game} 局谁赢了？`, '客户端没有给出胜负，请确认后再继续', (['blue', 'red'] as const).map(side => ({ do: 'winner', side, label: `${teamName(s, side)} 获胜` })));
    if (gameResultAwaitingTerminalSample(result)) {
      const late = now - Date.parse(result.endedAt) > 60000;
      return step('terminal', late ? 'todo' : 'wait', '正在收集赛后数据', late ? '客户端迟迟没有给出最终数据，可以先用已有记录' : '通常几秒内完成', late ? [{ do: 'accept-final', label: '使用现有记录' }] : []);
    }
    if (result.seriesComplete) {
      const upcoming = upcomingMatch(s);
      return step('series-complete', 'todo', '本场比赛结束', `${teamName(s, 'blue')} ${s.match.blueScore}:${s.match.redScore} ${teamName(s, 'red')}`, [...(upcoming ? [{ do: 'load-match' as const, matchId: upcoming.id, label: `载入下一场：${upcoming.title}` }] : []), { do: 'quick-match', label: '新建对阵' }]);
    }
    return step('next-game', automation(s).nextGame && p?.draftMode === 'auto' ? 'wait' : 'todo', `准备第 ${result.game + 1} 局`, automation(s).nextGame && p?.draftMode === 'auto' ? '客户端开始选人时会自动进入，也可以现在进入' : '保留本场比分，进入下一局', [{ do: 'next-game', label: '进入下一局' }]);
  }
  if (matchUnset(s)) return step('match', 'todo', '填写今天的对阵', '两个队名和赛制就够了，选手名单可以进游戏后一键登记', [{ do: 'quick-match', label: '快速开赛' }]);

  const pending = pendingContent(s).length > 0, take = [{ do: 'take' as const, label: '切入节目' }];
  if (rosterMissing(s)) return step('roster', 'todo', `蓝色方是哪一队？`, '选择后自动登记双方十名选手，之后换边也能自动识别', [{ do: 'adopt', teamId: s.match.blueTeamId, label: teamName(s, 'blue') }, { do: 'adopt', teamId: s.match.redTeamId, label: teamName(s, 'red') }]);
  if (s.match.game > 1 && s.phase === 'draft' && s.previewScene !== s.programScene && !sidesConfirmed(s))
    return step('take', 'todo', '核对蓝红方，再切入节目', `当前 ${teamName(s, 'blue')} 在蓝色方`, [...take, { do: 'swap-sides', label: '交换蓝红方' }]);
  if (s.previewScene !== s.programScene || pending && programState(s).match.seriesId !== s.match.seriesId)
    return automation(s).director === 'take' && s.phase !== 'pregame'
      ? step('auto-take', 'wait', '即将自动切入', '自动导播会在画面稳定后切换，也可以现在切入', take)
      : step('take', 'todo', '新画面已准备好', '看一眼右侧预监，没问题就切入节目', take);
  if (!outputActive(engine)) return step('go-live', 'todo', '可以开播了', '检查声音，然后开始推流或打开直播伴侣', [{ do: 'open', section: 'output', label: '去开播' }, { do: 'readiness', label: '开播准备' }]);
  if (pending) return step('take', 'todo', '有修改还没播出', `${pendingContent(s).slice(0, 3).join('、')}已更新`, take);
  if (s.match.game > 1 && s.phase === 'pregame' && !p?.autoSides) return step('sides', 'todo', '双方换边了吗？', `当前 ${teamName(s, 'blue')} 在蓝色方`, [{ do: 'swap-sides', label: '交换蓝红方' }]);
  if (s.connections.lcu.status !== 'connected' && s.connections.live.status !== 'connected') return step('client', 'wait', '等待英雄联盟客户端', '在这台电脑打开客户端，观澜会自动连接');
  if (s.phase === 'pregame') return step('draft', 'wait', '等待选人开始', '客户端进入选人后自动显示 BP');
  return step('running', 'ok', s.phase === 'draft' ? 'BP 进行中' : '直播进行中', automation(s).director === 'take' ? '画面跟随比赛自动切换' : '新画面准备好时会在这里提示');
}

export interface ReadinessItem { id: string; label: string; state: 'done' | 'wait' | 'todo'; detail: string; action?: NextAction & { label: string } }
/** The same facts as a list, for someone who wants to see the whole preparation at once. */
export function readiness(s: BroadcastState, engine?: EngineFacts | null): ReadinessItem[] {
  const obs = s.connections.obs.status === 'connected', unset = matchUnset(s), registered = s.players.filter(p => p.registeredPlayerId).length;
  const client = s.connections.lcu.status === 'connected' || s.connections.live.status === 'connected', live = outputActive(engine);
  const rosters = (['blue', 'red'] as const).map(side => s.teams.find(t => t.id === s.match[`${side}TeamId`])?.players.filter(p => p.account).length ?? 0);
  return [
    obs ? { id: 'engine', label: '直播引擎', state: 'done', detail: '已启动，画面与 HUD 自动配置完成' }
      : engine?.mode === 'external' || engine && !engine.available ? { id: 'engine', label: '直播引擎', state: 'todo', detail: '尚未连接 OBS', action: { do: 'open', section: 'video', label: '画面设置' } }
      : { id: 'engine', label: '直播引擎', state: engine?.running ? 'wait' : 'todo', detail: engine?.running ? '正在启动' : '尚未启动', ...(engine?.running ? {} : { action: { do: 'start-engine' as const, label: '启动' } }) },
    unset ? { id: 'match', label: '今天的对阵', state: 'todo', detail: '填写两个队名和赛制', action: { do: 'quick-match', label: '快速开赛' } }
      : { id: 'match', label: '今天的对阵', state: 'done', detail: `${teamName(s, 'blue')} vs ${teamName(s, 'red')} · ${s.match.format}`, action: { do: 'quick-match', label: '换一场' } },
    { id: 'client', label: '英雄联盟客户端', state: client ? 'done' : 'wait', detail: client ? '已连接，比赛数据自动读取' : '打开客户端后自动连接' },
    registered >= 6 || rosters.every(n => n >= 3) ? { id: 'roster', label: '选手名单', state: 'done', detail: `已登记 ${rosters[0]} + ${rosters[1]} 个游戏账号，蓝红方自动识别` }
      : { id: 'roster', label: '选手名单', state: 'wait', detail: '进入游戏后，一次点击登记十名选手', action: { do: 'manage', label: '手动填写' } },
    checkValid(s, 'audio') ? { id: 'audio', label: '声音', state: 'done', detail: `${s.production!.checks.audio!.actor} 已试听` }
      : { id: 'audio', label: '声音', state: 'todo', detail: '戴上耳机听一下游戏声与解说声；麦克风默认关闭', action: { do: 'open', section: 'audio', label: '检查声音' } },
    live ? { id: 'output', label: '开播', state: 'done', detail: '节目正在送出，请在平台确认画面与声音' }
      : { id: 'output', label: '开播', state: 'todo', detail: '填写推流地址，或使用直播伴侣', action: { do: 'open', section: 'output', label: '去开播' } },
  ];
}
