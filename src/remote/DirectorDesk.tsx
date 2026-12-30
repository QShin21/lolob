import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ListChecks, Siren, Zap } from 'lucide-react';
import '../broadcast-base.css';
import { applicationLabel, pendingContent, sceneLabel } from '../../shared/presentation';
import { feedsStillStaged } from '../../shared/player-feeds';
import type { RemoteCapability } from '../../shared/remote';
import type { BroadcastState, Champion, ControlSeat, Notice, NoticeKind, Scene, StateContext } from '../../shared/types';
import { BroadcastCanvas } from '../components/BroadcastCanvas';
import { Notification, TaskTabs } from '../components/ConsoleUI';
import { sceneDetails, sceneInfo } from '../lib';
import { ScoreStrip } from './CommentatorDesk';
import { RemoteActionError } from './connection';
import { MatchPanel, MixPanel, ReplayPanel, TickerPanel, type PanelContext } from './DirectorPanels';
import { Banners, Contain, MyMicrophone, People, ReturnPicture, TopBar, useRemote, Volumes } from './parts';
import type { DeskProps } from './RemoteApp';

const GraphicsPanel = lazy(() => import('./GraphicsPanel'));
const Draft = lazy(() => import('../pages/Draft').then(module => ({ default: module.Draft })));
const RundownPanel = lazy(() => import('./RundownPanel'));

type TabId = 'ticker' | 'graphics' | 'match' | 'draft' | 'replay' | 'rundown' | 'mix';
const tabs: { id: TabId; label: string; needs: RemoteCapability }[] = [
  { id: 'ticker', label: '字幕', needs: 'ticker' }, { id: 'graphics', label: '包装', needs: 'preview' }, { id: 'match', label: '赛事资料', needs: 'match' },
  { id: 'draft', label: 'BP', needs: 'match' }, { id: 'replay', label: '回放', needs: 'replay' }, { id: 'rundown', label: '播单', needs: 'replay' }, { id: 'mix', label: '混音', needs: 'mix' },
];

/** Hands the shared workbench components a state that says who may do what at this page. */
function seatState(state: BroadcastState, seat: ControlSeat, take: boolean): BroadcastState {
  if (!state.production) return state;
  // Fields the gateway keeps to itself; the shared components expect them to exist.
  const kept = { checks: {}, scores: {}, baseScores: {}, draftUndo: [], assignments: [], invalidAttempts: [], corrections: [], objectives: [], objectiveRules: [], alerts: [], rundown: [], clips: [], marks: [], videos: [], audit: [] };
  const production = { ...kept, ...state.production, control: { owner: take ? seat.id : '', name: take ? seat.name : '主控端' }, hotkeys: {} };
  return { ...state, production: production as unknown as NonNullable<BroadcastState['production']> };
}

function Scenes({ ctx }: { ctx: PanelContext }) {
  const { state } = ctx, [busy, setBusy] = useState<Scene | null>(null);
  const scenes = [...Object.keys(sceneInfo), ...(state.customScenes ?? []).map(scene => scene.id)] as Scene[];
  return <section className="panel remote-scenes" aria-label="场景库"><h2>场景库<small>点选后进入预监</small></h2>
    <div>{scenes.map(scene => <button key={scene} disabled={!!busy || !ctx.connected} aria-pressed={state.previewScene === scene} title={sceneDetails(state, scene).description}
      onClick={async () => { setBusy(scene); try { await ctx.send({ type: 'preview-scene', scene }); } catch { /* reported by send */ } finally { setBusy(null); } }}>
      <span>{busy === scene ? '准备中…' : sceneDetails(state, scene).name}</span>{state.programScene === scene && <b className="bus-tag pgm">PGM</b>}{state.previewScene === scene && <b className="bus-tag pvw">PVW</b>}
    </button>)}</div>
  </section>;
}

function TakeBar({ ctx }: { ctx: PanelContext }) {
  const { state, control } = ctx, [busy, setBusy] = useState(''), [error, setError] = useState('');
  const diff = useId(), urgent = useId(), pending = pendingContent(state), name = sceneDetails(state, state.previewScene).name;
  const reason = !ctx.connected ? '连接中断，恢复后再切入' : state.connections.obs?.status !== 'connected' ? '主控端尚未连接 OBS' : state.production?.application?.status === 'requested' ? '等待 OBS 应用本次切入' : '';
  const run = async (label: string, work: () => Promise<void>) => { setBusy(label); setError(''); try { await work(); } catch (e) { setError(e instanceof Error ? e.message : '操作未完成'); } finally { setBusy(''); } };
  const immediate = (action: 'analysis-off' | 'feeds-off' | 'undo') => ctx.quiet({ type: 'production', command: { op: 'immediate', action } });
  return <section className="panel remote-take" aria-label="切入节目">
    <span className="bus-tag pvw">PVW</span>
    <div><strong title={name}>{sceneLabel(state, state.previewScene, name)}</strong><button className="text-button" popoverTarget={diff}><ListChecks size={13}/>{pending.length ? `${pending.length} 类待播变化` : '与节目一致'}</button></div>
    {(error || reason) && <p role={error ? 'alert' : 'status'} data-error={!!error}>{error || reason}</p>}
    <button className="button" popoverTarget={urgent}><Siren size={15}/>应急</button>
    <button className="take-button" disabled={!!reason || !!busy} onClick={() => void run('take', () => ctx.quiet({ type: 'take', scene: state.previewScene }))}><Zap size={16}/>{busy === 'take' ? '等待主控端…' : '切入节目'}</button>
    <div id={diff} popover="auto" className="broadcast-popover"><h3>本次待播内容</h3>{pending.length ? <ul>{pending.map(item => <li key={item}>{item}</li>)}</ul> : <p>当前预监与节目一致。</p>}<p>其他人已保存的内容会一并切入。</p></div>
    <div id={urgent} popover="auto" className="broadcast-popover"><h3>应急操作</h3><p>点击后立即影响节目。</p>
      <button className="button" disabled={!!busy || !ctx.connected} onClick={() => void run('live', () => control({ action: 'return-live' }))}>回到比赛</button>
      <button className="button danger" disabled={!!busy || !ctx.connected} onClick={() => void run('emergency', () => control({ action: 'emergency', reason: '远端导播切到备用画面' }))}>切到备用画面</button>
      <button className="button" disabled={!!busy || !ctx.connected} onClick={() => void run('analysis', () => immediate('analysis-off'))}>关闭节目分析</button>
      <button className="button" disabled={!!busy || !ctx.connected} onClick={() => void run('feeds', async () => { await immediate('feeds-off'); if (state.overlay.playerFeedsEnabled) ctx.notify(feedsStillStaged, 'warning'); })}>关闭选手画面</button>
      <button className="button" disabled={!!busy || !ctx.connected} onClick={() => void run('undo', () => immediate('undo'))}>撤回上次切换</button>
    </div>
  </section>;
}

export default function DirectorDesk({ leave, setUnsaved }: DeskProps) {
  const { session, link } = useRemote();
  const self = link.self!, caps = self.capabilities, connected = link.phase === 'online';
  const [champions, setChampions] = useState<Champion[]>([]), [notice, setNotice] = useState<Notice | null>(null);
  const [sidebar, setSidebar] = useState(true), [monitors, setMonitors] = useState(true);
  const [tab, setTab] = useState<TabId>('ticker'), [dirty, setDirty] = useState<Partial<Record<TabId, boolean>>>({}), [visited, setVisited] = useState<TabId[]>([]);
  const notify = (message: string, kind: NoticeKind = 'info') => setNotice({ id: Date.now(), message, kind } as Notice);
  useEffect(() => { if (!notice || notice.kind === 'error') return; const timer = setTimeout(() => setNotice(null), 4000); return () => clearTimeout(timer); }, [notice]);
  useEffect(() => { let stopped = false; void fetch('/api/champions').then(r => r.ok ? r.json() : Promise.reject()).then(data => { if (!stopped) setChampions(data.champions ?? []); }).catch(() => { if (!stopped) notify('英雄资料暂时取不到，刷新页面可重试', 'warning'); }); return () => { stopped = true; }; }, []);
  const seenRights = useRef(link.rightsChanged);
  useEffect(() => { if (seenRights.current !== link.rightsChanged) { seenRights.current = link.rightsChanged; notify('主控端更新了你的权限'); } }, [link.rightsChanged]);
  const unsaved = Object.values(dirty).some(Boolean);
  useEffect(() => { setUnsaved(unsaved); return () => setUnsaved(false); }, [unsaved]);

  const seat = useMemo<ControlSeat>(() => ({ id: 'remote', name: self.name, role: caps.includes('preview') || caps.includes('match') ? 'director' : 'readonly' } as ControlSeat), [self.name, caps]);
  const source = link.view?.state, state = useMemo(() => source && seatState(source, seat, caps.includes('take')), [source, seat, caps]);
  // A tab whose right was withdrawn stays readable while it holds text nobody has saved.
  const open = tabs.filter(item => caps.includes(item.needs) || dirty[item.id]), current = open.find(item => item.id === tab)?.id ?? open[0]?.id;
  useEffect(() => { if (current && !visited.includes(current)) setVisited([...visited, current]); }, [current]);
  if (!state) return <main className="remote-notice-page"><section role="status"><span className="remote-spinner"/><h1 className="gl-title">正在同步节目内容</h1></section></main>;

  const quiet: PanelContext['quiet'] = action => { const { expectedConfigVersion, requestId: _, ...body } = action as Record<string, unknown>; return session.connection.action(body, typeof expectedConfigVersion === 'number' ? expectedConfigVersion : undefined); };
  const send: StateContext['send'] = async action => {
    try { await quiet(action); }
    catch (error) { notify(error instanceof RemoteActionError && error.code === 'conflict' ? '配置已被其他人更新，本地输入已保留。请核对最新内容后再保存' : error instanceof Error ? error.message : '操作未完成', 'error'); throw error; }
  };
  const base: PanelContext = { state, champions, seat, connected, notify, send, quiet, control: command => session.connection.control(command), console: link.view?.console, caps };
  const panel = (id: TabId) => {
    const allowed = caps.includes(tabs.find(item => item.id === id)!.needs);
    const ctx: PanelContext = allowed ? base : { ...base, connected: false, send: async () => { notify('这项权限已收回，内容没有保存', 'error'); throw new Error('这项权限已收回'); } };
    const onDirty = (value: boolean) => setDirty(all => all[id] === value ? all : { ...all, [id]: value });
    return <>
      {!allowed && <div className="gl-callout" data-tone="warn" role="alert"><p>这项权限已收回，内容没有保存。可先复制文字，再关闭此页签。</p><button className="button small" onClick={() => { onDirty(false); setVisited(list => list.filter(v => v !== id)); }}>关闭此页签</button></div>}
      {id === 'ticker' ? <TickerPanel ctx={ctx} onDirty={onDirty}/> : id === 'match' ? <MatchPanel ctx={ctx} onDirty={onDirty}/> : id === 'replay' ? <ReplayPanel ctx={ctx} onDirty={onDirty}/> : id === 'mix' ? <MixPanel ctx={ctx}/>
        : <Suspense fallback={<p className="muted" role="status">正在打开…</p>}>{id === 'graphics' ? <GraphicsPanel ctx={ctx} onDirty={onDirty}/> : id === 'draft' ? <Draft {...ctx}/> : <RundownPanel ctx={ctx}/>}</Suspense>}
    </>;
  };
  const receipt = state.production?.application?.status;
  return <div className="remote-desk remote-desk-director" data-sidebar={sidebar}>
    <TopBar title={state.match.title} sidebar={sidebar} onSidebar={() => setSidebar(!sidebar)} onLeave={leave}/>
    <Banners/>
    <main>
      <div className="remote-monitor-head"><ScoreStrip summary={link.view?.summary}/><button className="text-button" aria-expanded={monitors} onClick={() => setMonitors(!monitors)}>{monitors ? '收起监视器' : '展开监视器'}</button></div>
      <div className="remote-monitors" hidden={!monitors}>
        <figure className="remote-monitor-pane" data-bus="pgm"><figcaption><span className="bus-tag pgm">PGM</span><strong>{sceneDetails(state, state.programScene).name}</strong></figcaption>
          <ReturnPicture/><small className="remote-receipt-line" data-failed={receipt === 'failed'}>{applicationLabel(state)}</small></figure>
        <figure className="remote-monitor-pane" data-bus="pvw"><figcaption><span className="bus-tag pvw">PVW</span><strong>{sceneDetails(state, state.previewScene).name}</strong></figcaption>
          <div className="remote-picture"><Contain key={state.previewScene} fallback={<p role="status">这个场景暂时不能在远端预览</p>}><BroadcastCanvas bus="preview" state={state} champions={champions} scene={state.previewScene}/></Contain></div><small className="remote-receipt-line">排版示意 · 游戏与 OBS 合成以主控端为准</small></figure>
      </div>
      {caps.includes('take') && <TakeBar ctx={base}/>}
      {caps.includes('preview') && <Scenes ctx={base}/>}
      {open.length ? <section className="panel remote-work" aria-label="制作内容">
        <TaskTabs label="制作内容" value={current!} onChange={setTab} items={open.map(({ id, label }) => ({ id, label: dirty[id] ? `${label} ·` : label }))}/>
        {open.filter(item => item.id === current || visited.includes(item.id)).map(item => <div key={item.id} role="tabpanel" data-tab={item.id} aria-label={item.label} hidden={item.id !== current}><Contain fallback={<p className="error" role="alert">这个页签出错了，其他内容不受影响。刷新页面可以重试。</p>}>{panel(item.id)}</Contain></div>)}
      </section> : !caps.includes('take') && <p className="remote-readonly-note muted">{caps.includes('voice') ? '当前席位只能查看和通话' : '当前席位仅可查看画面与状态'}</p>}
    </main>
    {sidebar && <aside><MyMicrophone/>{caps.includes('voice') && <People/>}<Volumes gameAudio={link.engine.game}/></aside>}
    {notice && <div className="remote-toast"><Notification notice={notice} dismiss={() => setNotice(null)}/></div>}
  </div>;
}
