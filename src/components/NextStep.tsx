import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, Check, Circle, Clock3, ListChecks, Sparkles } from 'lucide-react';
import type { StateContext } from '../../shared/types';
import { nextStep, readiness, type NextAction } from '../../shared/next-step';
import { automation, type DirectorMode } from '../../shared/automation';
import { quickFormats } from '../../shared/quick-match';
import type { SettingsSection } from '../pages/Settings';
import type { WorkflowPage } from './DirectorWorkflow';
import { api } from '../lib';
import { openAppOperation } from './AppOperations';
import { refreshEngineStatus, useEngineStatus } from './useEngineStatus';
import './next-step.css';

export type GuideNavigate = (page: WorkflowPage, section?: SettingsSection) => void;
const localHost = () => ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
export const openQuickMatch = () => window.dispatchEvent(new Event('guanlan:quick-match'));
const directorChoices: { id: DirectorMode; label: string; title: string }[] = [
  { id: 'off', label: '手动', title: '预监与节目都由人工选择' },
  { id: 'prepare', label: '自动准备', title: '比赛进入新阶段时自动准备预监，切入由人工决定' },
  { id: 'take', label: '全自动', title: 'BP、阵容、对局和赛后画面自动切入节目；人工切换后，本阶段不再自动切换' },
];
const isOwner = ({ state, seat, connected }: StateContext) => connected !== false && seat?.role === 'director' && state.production?.control?.owner === seat.id;

/** Every shortcut goes through the action the full page uses, so nothing here has its own rules. */
export function useNextActions(ctx: StateContext, navigate: GuideNavigate) {
  const { state, send, notify } = ctx, [busy, setBusy] = useState(false), active = useRef(false);
  const act = async (action: NextAction) => {
    if (action.do === 'open') return navigate('settings', action.section);
    if (action.do === 'manage') return navigate('manage');
    if (action.do === 'quick-match') return openQuickMatch();
    if (action.do === 'readiness') return openAppOperation('guide');
    if (active.current) return;
    active.current = true; setBusy(true);
    try {
      switch (action.do) {
        case 'claim': await api('/api/control/claim', { method: 'POST', body: JSON.stringify({ reason: '在导播台接管节目控制' }) }); notify('已接管节目控制'); break;
        case 'start-engine': await api('/api/obs/engine/start', { method: 'POST', body: '{}' }); notify('直播引擎已启动'); void refreshEngineStatus(); break;
        case 'winner': await send({ type: 'finalize-game', winner: action.side }); notify('已确认胜方，比分已更新'); break;
        case 'accept-final': await send({ type: 'production', command: { op: 'accept-final', reason: '终局接口超过一分钟未返回，沿用现有记录' } }); break;
        case 'next-game': await send({ type: 'next-game' }); notify('已进入下一局'); break;
        case 'load-match': await send({ type: 'load-match', matchId: action.matchId }); notify('已载入下一场比赛'); break;
        case 'swap-sides': await send({ type: 'set-match', patch: { blueTeamId: state.match.redTeamId, redTeamId: state.match.blueTeamId } }); notify('已交换蓝红方'); break;
        case 'adopt': await send({ type: 'adopt-roster', blueTeamId: action.teamId }); notify('双方选手已登记，之后换边会自动识别'); break;
        case 'take': await send({ type: 'take', scene: state.previewScene }); break;
      }
    } catch (error) { notify(error instanceof Error ? error.message : '操作未完成，请重试', 'error'); }
    finally { active.current = false; setBusy(false); }
  };
  return { act, busy };
}

const toneIcon = { todo: ArrowRight, wait: Clock3, ok: Check, alert: AlertTriangle };
export function NextStepBar(ctx: StateContext & { onNavigate: GuideNavigate }) {
  const engine = useEngineStatus(), { act, busy } = useNextActions(ctx, ctx.onNavigate), owner = isOwner(ctx);
  const step = nextStep(ctx.state, { seat: ctx.seat, connected: ctx.connected, host: localHost(), engine }), Icon = toneIcon[step.tone];
  const mode = automation(ctx.state).director;
  return <section className="next-step" data-tone={step.tone} data-step={step.id} aria-label="下一步">
    <Icon className="next-step-icon" size={18} aria-hidden="true"/>
    <p role="status"><strong>{step.title}</strong><span title={step.detail}>{step.detail}</span></p>
    <div className="next-step-actions">{step.actions.map((action, index) => <button key={action.label + index} className={`button small ${index === 0 || step.id === 'winner' || step.id === 'roster' ? 'primary' : ''}`} disabled={busy} title={action.label} onClick={() => void act(action)}>{action.label}</button>)}</div>
    <div className="next-step-director" role="group" aria-label="自动导播"><Sparkles size={15} aria-hidden="true"/><span>自动导播</span>
      {directorChoices.map(choice => <button key={choice.id} aria-pressed={mode === choice.id} title={choice.title} disabled={!owner} onClick={() => void ctx.send({ type: 'production', command: { op: 'settings', automation: { director: choice.id } } }).catch(() => {})}>{choice.label}</button>)}
    </div>
    <button className="next-step-checklist" title="开播准备" aria-label="开播准备" onClick={() => openAppOperation('guide')}><ListChecks size={17}/></button>
  </section>;
}

/** Replaces the page-by-page text guide: each line shows what is true now and carries the button that fixes it. */
export function ReadinessPanel(ctx: StateContext & { onNavigate: GuideNavigate; onClose: () => void }) {
  const engine = useEngineStatus(), { act, busy } = useNextActions(ctx, ctx.onNavigate), settings = automation(ctx.state), owner = isOwner(ctx), p = ctx.state.production;
  const items = readiness(ctx.state, engine), done = items.filter(item => item.state === 'done').length;
  const icons = { done: Check, wait: Clock3, todo: Circle };
  const set = (automation: Partial<typeof settings>, autoSides?: boolean) => void ctx.send({ type: 'production', command: { op: 'settings', ...(autoSides === undefined ? { automation } : { autoSides }) } }).catch(() => {});
  const toggles = [
    { label: '自动识别蓝红方', note: '按选手账号判断换边', on: !!p?.autoSides, change: (on: boolean) => set({}, on) },
    { label: '自动进入下一局', note: '胜方已确认且客户端开始选人时', on: settings.nextGame, change: (nextGame: boolean) => set({ nextGame }) },
    { label: '自动完成技术检查', note: '身份、数据、采集与磁盘；声音和平台由人工确认', on: settings.checks, change: (checks: boolean) => set({ checks }) },
  ];
  return <div className="readiness">
    <p className="readiness-summary" role="status">{done === items.length ? '全部就绪' : `已完成 ${done} / ${items.length} 项`}，打开哪一步都可以，顺序不限。</p>
    <ul className="readiness-list">{items.map(item => { const Icon = icons[item.state]; return <li key={item.id} data-state={item.state}>
      <Icon size={17} aria-label={{ done: '已完成', wait: '等待中', todo: '待处理' }[item.state]}/><div><strong>{item.label}</strong><small>{item.detail}</small></div>
      {item.action && <button className={`button small ${item.state === 'todo' ? 'primary' : ''}`} disabled={busy} onClick={() => { if (['open', 'manage', 'quick-match'].includes(item.action!.do)) ctx.onClose(); void act(item.action!); }}>{item.action.label}</button>}
    </li>; })}</ul>
    <h3>自动化</h3>
    <div className="readiness-automation">
      <label><span>自动导播<small>{directorChoices.find(choice => choice.id === settings.director)!.title}</small></span><select value={settings.director} disabled={!owner} onChange={event => set({ director: event.target.value as DirectorMode })}>{directorChoices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}</select></label>
      {toggles.map(toggle => <label key={toggle.label}><span>{toggle.label}<small>{toggle.note}</small></span><input type="checkbox" checked={toggle.on} disabled={!owner} onChange={event => toggle.change(event.target.checked)}/></label>)}
    </div>
    <p className="readiness-note">开始和停止直播始终由人工操作。</p>
  </div>;
}

export function QuickMatchDialog(ctx: StateContext) {
  const { state, send, notify } = ctx, dialog = useRef<HTMLDialogElement>(null);
  const [blueName, setBlue] = useState(''), [redName, setRed] = useState(''), [format, setFormat] = useState('BO3'), [title, setTitle] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    const open = () => { setError(''); if (!dialog.current?.open) dialog.current?.showModal(); };
    window.addEventListener('guanlan:quick-match', open); return () => window.removeEventListener('guanlan:quick-match', open);
  }, []);
  const names = [...new Set(state.teams.filter(team => !(['blue', 'red'].includes(team.id) && !team.players.length)).map(team => team.name))];
  async function submit() {
    setBusy(true); setError('');
    try { await send({ type: 'quick-match', blueName, redName, format, title }); notify('对阵已就绪，进入游戏后会自动读取数据'); setBlue(''); setRed(''); setTitle(''); dialog.current?.close(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '未能创建对阵，请重试'); }
    finally { setBusy(false); }
  }
  const running = state.phase === 'live' && !state.finishedGameId;
  return <dialog ref={dialog} className="quick-match" aria-label="快速开赛">
    <form method="dialog" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <header><h2>快速开赛</h2><button type="button" className="button" onClick={() => dialog.current?.close()}>关闭</button></header>
      <p>填写两个队名即可。已有的队伍会沿用名单和队标，新队伍自动建立。</p>
      <datalist id="quick-match-teams">{names.map(name => <option key={name} value={name}/>)}</datalist>
      <div className="quick-match-fields">
        <label className="field"><span>蓝色方</span><input autoFocus required maxLength={80} list="quick-match-teams" value={blueName} onChange={event => setBlue(event.target.value)}/></label>
        <label className="field"><span>红色方</span><input required maxLength={80} list="quick-match-teams" value={redName} onChange={event => setRed(event.target.value)}/></label>
        <label className="field"><span>赛制</span><select value={format} onChange={event => setFormat(event.target.value)}>{quickFormats.map(value => <option key={value} value={value}>{value === 'BO1' ? 'BO1 · 一局定胜负' : `${value} · ${value.slice(2)} 局 ${(Number(value.slice(2)) + 1) / 2} 胜`}</option>)}</select></label>
        <label className="field"><span>比赛名称（可不填）</span><input maxLength={150} value={title} onChange={event => setTitle(event.target.value)} placeholder={blueName && redName ? `${blueName} vs ${redName}` : ''}/></label>
      </div>
      <p>蓝红方暂时不确定也没关系，进入游戏后可以一键更正。</p>
      {running && <p className="quick-match-warning" role="alert">当前这一局还没有保存结果，换成新对阵会清空它的实时数据。</p>}
      {error && <p className="quick-match-error" role="alert">{error}</p>}
      <div className="app-operation-actions"><button className="button primary" disabled={busy || !blueName.trim() || !redName.trim() || !isOwner(ctx)}>{busy ? '正在准备…' : '准备这场比赛'}</button>{!isOwner(ctx) && <small>由当前主导播席操作</small>}</div>
    </form>
  </dialog>;
}
