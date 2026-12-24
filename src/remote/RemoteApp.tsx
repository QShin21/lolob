import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { remotePresets, type RemoteErrorCode } from '../../shared/remote';
import { BrandMark } from '../components/BrandMark';
import { CommentatorDesk } from './CommentatorDesk';
import { Contain, DeviceFields, Dialog, SessionContext, useMicrophoneKeys, useRemote } from './parts';
import type { RemoteSession } from './session';

const DirectorDesk = lazy(() => import('./DirectorDesk'));

function Notice({ title, detail, children, busy }: { title: string; detail?: string; children?: ReactNode; busy?: boolean }) {
  return <main className="remote-notice-page"><section role={busy ? 'status' : 'alert'}>
    <BrandMark size={40}/><h1 className="gl-title">{title}</h1>{detail && <p>{detail}</p>}{busy && <span className="remote-spinner" aria-hidden="true"/>}{children}
  </section></main>;
}

const supported = () => window.isSecureContext && 'RTCPeerConnection' in window && !!navigator.mediaDevices?.getUserMedia && 'setSinkId' in HTMLMediaElement.prototype && 'showModal' in HTMLDialogElement.prototype;

function Ended({ code, restart }: { code: RemoteErrorCode | 'left'; restart: () => void }) {
  const [wait, setWait] = useState(code === 'too-many-attempts' ? 60 : 0);
  useEffect(() => { if (!wait) return; const timer = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(timer); }, [wait]);
  switch (code) {
    case 'left': return <Notice title="已离开协作" detail="关闭这个页面即可。需要回来时点下面的按钮。"><button className="button primary" onClick={restart}>重新加入</button></Notice>;
    case 'revoked': return <Notice title="链接已失效" detail="主控端已停用或更换了这条链接，请向主控端要一条新链接。"/>;
    case 'bound-elsewhere': return <Notice title="这条链接已在另一台设备上使用" detail="更换设备、浏览器或清除缓存后，请让主控端换新链接。"/>;
    case 'full': return <Notice title="人数已满" detail="同时在线的人数已到上限，请等其他人离开后重试。"><button className="button primary" onClick={restart}>重试</button></Notice>;
    case 'replaced': return <Notice title="你在另一个窗口打开了协作" detail="同一链接一次只能在一个窗口中使用，点击下方按钮可切回这里并断开另一窗口。"><button className="button primary" onClick={restart}>在这里继续</button></Notice>;
    case 'too-many-attempts': return <Notice title="尝试次数过多" detail="请 1 分钟后再试。"><button className="button primary" disabled={wait > 0} onClick={restart}>{wait > 0 ? `重试（${wait} 秒后）` : '重试'}</button></Notice>;
    case 'version': return <Notice title="页面版本已过期" detail="主控端已更新，刷新后即可继续。"><button className="button primary" onClick={() => location.reload()}>刷新页面</button></Notice>;
    case 'bad-link': return <Notice title="链接无效" detail="链接可能没有复制完整。请向主控端要回完整链接，再从头打开。"/>;
    default: return <Notice title="连接已断开" detail="主控端结束了这次连接。"><button className="button primary" onClick={restart}>重新连接</button></Notice>;
  }
}

function JoinCheck() {
  const { session, link, local } = useRemote();
  const self = link.self!, voice = self.capabilities.includes('voice'), director = self.kind === 'director';
  const [change, setChange] = useState(!local.returning);
  useEffect(() => { void session.listDevices(); }, [session]);
  // Ask for the microphone while the reason for asking is on the screen.
  useEffect(() => { if (voice) void session.openMic(); }, [session, voice]);
  const micFailed = voice && ['denied', 'missing', 'busy'].includes(local.mic);
  const summary = link.view?.summary, name = (list: { id: string; label: string }[], id: string, fallback: string) => list.find(d => d.id === id)?.label ?? fallback;
  const online = link.phase === 'online';
  return <main className="remote-join">
    <section className="remote-join-match">
      <BrandMark size={44}/>
      <h1 className="gl-title">{summary?.title || '观澜远端协作'}</h1>
      {summary && <p>{summary.teams.blue.name || '蓝方'} 对阵 {summary.teams.red.name || '红方'}</p>}
      <p className="remote-identity-line">你将以「{remotePresets[self.preset]?.label ?? '协作'}」席位加入：<strong>{self.name}</strong></p>
      {self.onAir && <p>开麦后，你的声音会播给观众。加入时麦克风是关的，由你自己打开。</p>}
    </section>
    <section className="panel remote-join-devices" aria-label="加入前检查">
      <h2>{change ? '加入前检查' : '重新加入'}</h2>
      {change || micFailed ? <DeviceFields/> : <dl className="gl-kv">
        {voice && <><dt>麦克风</dt><dd>{name(local.inputs, local.input, '系统默认麦克风')}</dd></>}
        <dt>耳机</dt><dd>{name(local.outputs, local.output, '系统默认输出')}</dd>
      </dl>}
      <footer>
        {!change && !micFailed && <button className="text-button" onClick={() => setChange(true)}>更换设备</button>}
        {micFailed && director && <button className="button" disabled={!online} onClick={() => session.join()}>不开麦克风加入（仅收听）</button>}
        <button className="button primary remote-join-button" disabled={!online || voice && (local.mic !== 'ready' || !local.headphones)} onClick={() => session.join()}>{!online ? '正在加入…' : change ? '加入' : '重新加入'}</button>
      </footer>
      {voice && local.mic === 'ready' && !local.headphones && <p className="muted remote-join-hint">戴好耳机并勾选后才能加入</p>}
    </section>
  </main>;
}

export interface DeskProps { leave: () => void; setUnsaved: (unsaved: boolean) => void }

function Stage() {
  const { session, link, local } = useRemote();
  const [leaving, setLeaving] = useState(false), [unsaved, setUnsaved] = useState(false);
  useMicrophoneKeys(session);
  useEffect(() => { if (!unsaved) return; const warn = (event: BeforeUnloadEvent) => event.preventDefault(); addEventListener('beforeunload', warn); return () => removeEventListener('beforeunload', warn); }, [unsaved]);
  if (link.phase === 'ended') return <Ended code={link.end!.code} restart={() => session.connection.start()}/>;
  if (link.phase === 'waiting') return <Notice busy title="主控端已停止远端协作" detail="等待主控端重新启动，本页会自动检测。"/>;
  if (!link.self) return link.failures >= 3
    ? <Notice busy title="无法连接到主控端" detail="请检查网络，或确认主控端已启动远端协作。本页会继续重试。"/>
    : <Notice busy title="正在连接主控端"/>;
  if (!local.joined) return <JoinCheck/>;
  const onAir = link.self.onAir, desk: DeskProps = { leave: () => setLeaving(true), setUnsaved };
  return <>
    {link.self.kind === 'commentator' ? <CommentatorDesk {...desk}/> : <Suspense fallback={<Notice busy title="正在打开导播台"/>}><DirectorDesk {...desk}/></Suspense>}
    {leaving && <Dialog title={onAir ? '离开协作' : '确定要离开协作吗？'} close={() => setLeaving(false)} footer={<><button className="button" onClick={() => { setLeaving(false); session.leave(); }}>离开</button><button className="button primary" onClick={() => setLeaving(false)}>{onAir ? '继续解说' : '继续协作'}</button></>}>
      {onAir && <p>离开后，你的声音会从节目中消失。</p>}{unsaved && <p>当前有未保存的修改，离开后会丢失。</p>}{!onAir && !unsaved && <p>之后仍可用同一条链接回来。</p>}
    </Dialog>}
  </>;
}

export function RemoteApp({ session }: { session: RemoteSession }) {
  const [able] = useState(supported);
  useEffect(() => { if (able) session.connection.start(); }, [able, session]);
  // "remote-workbench" is the operator root of src/ui/base.css: element defaults apply below it.
  return <div className="remote-workbench">{able
    ? <SessionContext value={session}><Contain fallback={<Notice title="页面出错了" detail="刷新后可以回到通话。"><button className="button primary" onClick={() => location.reload()}>刷新页面</button></Notice>}><Stage/></Contain></SessionContext>
    : <Notice title="当前浏览器不支持" detail="请改用电脑版 Chrome 或 Edge 打开此链接。"/>}</div>;
}
