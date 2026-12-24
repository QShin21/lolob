import { Component, createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AlertTriangle, Expand, LogOut, Mic, MicOff, Moon, PanelRightClose, PanelRightOpen, Settings2, Shrink, Sun, Volume2, X } from 'lucide-react';
import type { RemotePerson } from '../../shared/remote';
import { BrandMark } from '../components/BrandMark';
import { useUiTheme } from '../ui-theme';
import { playTestTone } from './call';
import type { RemoteSession } from './session';

export const SessionContext = createContext<RemoteSession | null>(null);
export function useRemote() {
  const session = useContext(SessionContext)!;
  const link = useSyncExternalStore(session.connection.subscribe, session.connection.snapshot);
  const call = useSyncExternalStore(session.call.subscribe, session.call.snapshot);
  const local = useSyncExternalStore(session.subscribe, session.snapshot);
  return { session, link, call, local };
}

/** Keeps a failure where it happened: a broken panel must not end somebody's commentary. */
export class Contain extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/** The meter paints itself; levels change too often to go through React. */
export function LevelBar({ read, label }: { read: () => number; label: string }) {
  const bar = useRef<HTMLSpanElement>(null), source = useRef(read); source.current = read;
  useEffect(() => {
    let shown = 0;
    const timer = setInterval(() => { if (document.hidden) return; const next = source.current(); shown = next > shown ? next : Math.max(next, shown - 0.08); if (bar.current) bar.current.style.transform = `scaleX(${shown.toFixed(3)})`; }, 60);
    return () => clearInterval(timer);
  }, []);
  return <span className="remote-level" role="img" aria-label={label}><span ref={bar}/></span>;
}

export function Dialog({ title, close, children, footer }: { title: string; close: () => void; children: ReactNode; footer?: ReactNode }) {
  const element = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = element.current!; if (!dialog.open) dialog.showModal(); }, []);
  return <dialog ref={element} className="remote-dialog" aria-label={title} onCancel={event => { event.preventDefault(); close(); }} onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="remote-dialog-body">
      <header><h2>{title}</h2><button className="icon-button" aria-label="关闭" onClick={close}><X size={17}/></button></header>
      {children}
      {footer && <footer>{footer}</footer>}
    </div>
  </dialog>;
}

const micProblems = {
  denied: ['浏览器没有使用麦克风的权限', '点击地址栏左侧的图标，把“麦克风”改为“允许”，再点“重试”。'],
  missing: ['未检测到可用麦克风', '插好麦克风或耳麦后点“重试”。'],
  busy: ['麦克风打不开', '它可能正被其他软件占用。关闭那个软件，或换一个麦克风。'],
} as const;

/** Microphone and headphones, shared by the check before joining and the settings dialog. */
export function DeviceFields() {
  const { session, link, local } = useRemote();
  const voice = !!link.self?.capabilities.includes('voice');
  const [quiet, setQuiet] = useState(false), [playing, setPlaying] = useState(false);
  useEffect(() => {
    setQuiet(false); if (local.mic !== 'ready') return;
    let heard = false; const started = Date.now();
    const timer = setInterval(() => { if (session.level() > 0.12) { heard = true; setQuiet(false); } else if (!heard && Date.now() - started > 5000) setQuiet(true); }, 100);
    return () => clearInterval(timer);
  }, [local.mic, local.input, session]);
  const problem = local.mic in micProblems ? micProblems[local.mic as keyof typeof micProblems] : undefined;
  return <div className="remote-devices">
    {voice && <div className="remote-device">
      <label className="field"><span>麦克风</span>
        <select value={local.inputs.some(d => d.id === local.input) ? local.input : ''} disabled={local.mic === 'opening' || !!problem} onChange={event => session.chooseInput(event.target.value)}>
          <option value="">系统默认麦克风</option>{local.inputs.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
        </select>
      </label>
      {problem ? <div className="gl-callout" data-tone="warn" role="alert"><div><strong>{problem[0]}</strong><p>{problem[1]}</p></div><button className="button small" onClick={() => void session.openMic()}>重试</button></div>
        : <LevelBar read={() => session.level()} label="麦克风电平"/>}
      {!problem && <small role="status">{local.mic === 'opening' ? '正在打开麦克风，请在浏览器提示中点“允许”' : quiet ? '没有听到声音，请换一个麦克风试试' : '说句话，电平条应当跟着动'}</small>}
    </div>}
    <div className="remote-device">
      <label className="field"><span>耳机</span>
        <span className="remote-output"><select value={local.outputs.some(d => d.id === local.output) ? local.output : ''} onChange={event => session.chooseOutput(event.target.value)}>
          <option value="">系统默认输出</option>{local.outputs.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
        </select>
        <button type="button" className="button" disabled={playing} onClick={async () => { setPlaying(true); try { await playTestTone(local.output); } finally { setPlaying(false); } }}><Volume2 size={15}/>{playing ? '正在播放' : '播放测试音'}</button></span>
      </label>
    </div>
    {voice && <label className="remote-check"><input type="checkbox" checked={local.headphones} onChange={event => session.confirmHeadphones(event.target.checked)}/><span>我已戴好耳机<small>外放会让其他人和观众听到回声</small></span></label>}
  </div>;
}

export function TopBar({ title, sidebar, onSidebar, onLeave }: { title: string; sidebar: boolean; onSidebar: () => void; onLeave: () => void }) {
  const { link, call } = useRemote();
  const { theme, setTheme } = useUiTheme();
  const [full, setFull] = useState(false), [settings, setSettings] = useState(false);
  useEffect(() => { const sync = () => setFull(!!document.fullscreenElement); document.addEventListener('fullscreenchange', sync); return () => document.removeEventListener('fullscreenchange', sync); }, []);
  const relayed = call.path === 'relay' || link.people.find(person => person.id === link.self?.id)?.media.path === 'relay';
  const status = link.phase !== 'online' ? ['amber', '正在重连'] : !link.engine.ready ? ['amber', '等待主控端通话'] : call.state === 'connected' ? ['green', `${relayed ? '中转' : '直连'}${call.rttMs === undefined ? '' : ` · ${call.rttMs} ms`}`] : ['amber', '正在接通'];
  return <header className="remote-topbar">
    <span className="remote-brand"><BrandMark size={22} tile={false}/><strong className="gl-title" title={title}>{title || '观澜远端协作'}</strong></span>
    <span className="remote-link-status" role="status"><i className={`status-dot ${status[0]}`}/>{status[1]}</span>
    <nav aria-label="页面操作">
      <button className="icon-button" aria-label={sidebar ? '收起侧栏' : '展开侧栏'} title={sidebar ? '收起侧栏' : '展开侧栏'} onClick={onSidebar}>{sidebar ? <PanelRightClose size={17}/> : <PanelRightOpen size={17}/>}</button>
      <button className="icon-button" aria-label={full ? '退出全屏' : '全屏'} title={full ? '退出全屏' : '全屏'} onClick={() => void (full ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {})}>{full ? <Shrink size={17}/> : <Expand size={17}/>}</button>
      <button className="icon-button" aria-label={theme === 'dark' ? '切换到浅色' : '切换到深色'} title={theme === 'dark' ? '切换到浅色' : '切换到深色'} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={17}/> : <Moon size={17}/>}</button>
      <button className="button ghost" onClick={() => setSettings(true)}><Settings2 size={15}/>设备设置</button>
      <button className="button ghost" onClick={onLeave}><LogOut size={15}/>离开</button>
    </nav>
    {settings && <Dialog title="设备设置" close={() => setSettings(false)} footer={<button className="button primary" onClick={() => setSettings(false)}>完成</button>}><DeviceFields/><p className="muted">改动立即生效，通话不会中断。</p></Dialog>}
  </header>;
}

export function Banners() {
  const { session, link, local, call } = useRemote();
  const [settings, setSettings] = useState(false);
  const lost = local.micLost ? '麦克风' : local.outputLost ? '耳机' : '';
  return <>
    {link.phase !== 'online' && <div className="remote-banner" role="alert"><AlertTriangle size={16}/><span>连接中断，正在重连…{call.state === 'connected' ? '通话仍在继续，操作要等恢复后再做。' : ''}</span></div>}
    {lost && <div className="remote-banner" role="alert"><AlertTriangle size={16}/><span>当前{lost}已断开，请重新选择设备</span><button className="button small" onClick={() => { if (local.micLost) void session.openMic(''); setSettings(true); }}>设备设置</button></div>}
    {settings && <Dialog title="设备设置" close={() => setSettings(false)} footer={<button className="button primary" onClick={() => setSettings(false)}>完成</button>}><DeviceFields/></Dialog>}
  </>;
}

/** State first, what a press does second. Red is kept for "the audience hears this". */
export function MyMicrophone({ compact = false }: { compact?: boolean }) {
  const { session, link, local } = useRemote();
  if (!link.self?.capabilities.includes('voice')) return null;
  const onAir = link.self.onAir, blocked = session.blocked;
  const [tone, state, hint] = blocked ? ['blocked', '主控端已将你禁麦', '解除后可以继续说话']
    : local.mic === 'opening' ? ['muted', '正在打开麦克风', '请在浏览器提示中点“允许”']
    : local.muted || local.mic !== 'ready' ? ['muted', '已静音', local.mic in micProblems ? micProblems[local.mic as keyof typeof micProblems][0] : '点击或按空格开麦']
    : local.held ? ['held', '临时静音中', '松开恢复收音']
    : onAir ? ['air', '正在播出 · 进节目', '点击或按空格静音'] : ['open', '开麦中 · 仅通话', '点击或按空格静音'];
  return <section className="remote-mic" data-compact={compact} aria-label="我的麦克风">
    <button className="remote-mic-button" data-tone={tone} disabled={blocked || local.mic === 'opening'} onClick={() => void session.toggleMute()}>
      {['air', 'open'].includes(tone) ? <Mic size={22}/> : <MicOff size={22}/>}<span><strong>{state}</strong><small>{hint}</small></span>
    </button>
    {!compact && <><LevelBar read={() => local.muted || local.held ? 0 : session.level()} label="我的电平"/><small className="remote-mic-help">空格键切换开麦/静音，按住 Esc 下方 ~ 键临时静音</small></>}
  </section>;
}

/** Space switches the microphone, the key below Esc mutes while held. Physical keys, so input methods do not matter. */
export function useMicrophoneKeys(session: RemoteSession) {
  useEffect(() => {
    const paused = (event: KeyboardEvent) => event.isComposing || event.ctrlKey || event.altKey || event.metaKey || !session.state.joined || !session.canSpeak
      || !!document.querySelector('dialog[open], [popover]:popover-open') || !!(event.target as Element | null)?.closest?.('input:not([type="checkbox"], [type="radio"], [type="button"]), select, textarea, [contenteditable="true"], summary');
    const down = (event: KeyboardEvent) => {
      if (event.code === 'Space' && !paused(event)) { event.preventDefault(); if (!event.repeat) void session.toggleMute(); }
      else if (event.code === 'Backquote' && !paused(event)) { event.preventDefault(); session.hold(true); }
    };
    const up = (event: KeyboardEvent) => { if (event.code === 'Backquote') session.hold(false); };
    const release = () => session.hold(false);
    // A button clicked with the mouse must not swallow the next press of the space bar.
    const clicked = (event: MouseEvent) => { if (event.detail > 0) (event.target as Element).closest<HTMLElement>('button')?.blur(); };
    addEventListener('keydown', down, true); addEventListener('keyup', up, true); addEventListener('blur', release); addEventListener('click', clicked);
    return () => { removeEventListener('keydown', down, true); removeEventListener('keyup', up, true); removeEventListener('blur', release); removeEventListener('click', clicked); };
  }, [session]);
}

function Person({ person, self }: { person: RemotePerson; self: boolean }) {
  const speaking = !person.micMuted && (person.media.level ?? 0) > 0.2;
  const waiting = person.id !== 'host' && person.media.state !== 'connected';
  return <li className="gl-row" data-speaking={speaking}>
    <i className={`status-dot ${speaking ? 'green' : 'gray'}`} aria-hidden="true"/>
    <span className="remote-person-name" title={person.name}>{person.name}{self && <small>我</small>}</span>
    {person.onAir && <span className="gl-tag">进节目</span>}
    {waiting ? <small>正在接通</small> : person.blocked ? <small>已禁麦</small> : person.micMuted && <MicOff size={14} role="img" aria-label="已静音"/>}
  </li>;
}
export function People() {
  const { link } = useRemote();
  return <section className="remote-side-section" aria-label="通话成员"><h2>通话成员</h2>
    <ul className="gl-list">{link.people.map(person => <Person key={person.id} person={person} self={person.id === link.self?.id}/>)}</ul>
    {link.people.length <= 1 && <p className="muted">其他人加入后显示在这里</p>}
  </section>;
}
export function Volumes({ gameAudio }: { gameAudio: boolean }) {
  const { session, local } = useRemote();
  const row = (kind: 'voices' | 'game', label: string, off = false) => <label className="remote-volume" data-off={off}><span>{label}</span>
    <input type="range" min={0} max={1} step={0.01} disabled={off} value={local.volume[kind]} onChange={event => session.setVolume(kind, Number(event.target.value))}/><output className="gl-num">{Math.round(local.volume[kind] * 100)}</output>{off && <small>主控端没有发送比赛声音</small>}</label>;
  return <section className="remote-side-section" aria-label="音量"><h2>音量</h2>{row('voices', '其他人')}{row('game', '比赛声音', !gameAudio)}</section>;
}

/** The programme picture sent by the main workstation. */
export function ReturnPicture({ children }: { children?: ReactNode }) {
  const { session, link, call } = useRemote();
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => { session.call.showOn(video.current ?? undefined); return () => session.call.showOn(); }, [session]);
  const lost = call.state === 'lost' || link.phase !== 'online' && call.state !== 'connected';
  const message = !link.engine.ready ? '等待主控端启动通话' : !link.engine.video ? '主控端没有发送画面' : lost ? '画面中断，正在重连…' : call.state !== 'connected' || !call.video ? '正在接通画面…' : '';
  return <div className="remote-picture" data-dim={lost}>
    <video ref={video} playsInline autoPlay aria-label="节目画面"/>
    {message && <p role="status">{message}</p>}
    {!message && call.delayMs !== undefined && <span className="remote-delay gl-num">延迟 {call.delayMs} ms</span>}
    {children}
  </div>;
}
