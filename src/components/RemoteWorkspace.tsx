import { usePageVisible } from '../ui/keep-alive';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Copy, MicOff, Mic, Trash2 } from 'lucide-react';
import { remoteCapabilities, remotePresets, REMOTE_MAX_AIR, REMOTE_MAX_ONLINE, type RemoteCapability, type RemoteLink, type RemotePreset, type RemoteRelayStatus, type RemoteSettings, type RemoteSnapshot } from '../../shared/remote';
import type { NoticeKind } from '../../shared/types';
import { api } from '../lib';
import type { ObsEngineStatus } from './EmbeddedObs';
import { isOnAir, publishRemote, remoteHealth, useRemoteHost } from './useRemoteHost';
import './remote-workspace.css';

type Notify = (message: string, kind?: NoticeKind) => void;
type Call = (key: string, method: string, path: string, body?: unknown) => Promise<RemoteSnapshot | undefined>;
interface Tools { remote: RemoteSnapshot; call: Call; busy: string; notify: Notify; ask: (question: Question) => void }
interface Question { title: string; lines: string[]; confirm: string; cancel: string; run: () => Promise<unknown> }

function Confirm({ question, close }: { question: Question; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), id = useId(), [busy, setBusy] = useState(false);
  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="remote-host-dialog" aria-labelledby={id} onCancel={event => { event.preventDefault(); close(); }}>
    <h2 id={id}>{question.title}</h2>{question.lines.map(line => <p key={line}>{line}</p>)}
    <footer><button className="button" autoFocus onClick={close}>{question.cancel}</button><button className="button danger" disabled={busy} onClick={async () => { setBusy(true); await question.run(); close(); }}>{question.confirm}</button></footer>
  </dialog>;
}

const ago = (iso?: string) => {
  if (!iso) return ''; const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60000);
  return minutes < 1 ? '刚刚' : minutes < 60 ? `${minutes} 分钟前` : minutes < 1440 ? `${Math.floor(minutes / 60)} 小时前` : new Date(iso).toLocaleDateString('zh-CN');
};

/* ---------- relays ---------- */
function CodeField({ label, action, busy, submit, cancel }: { label: string; action: string; busy: boolean; submit: (code: string) => Promise<boolean>; cancel?: () => void }) {
  const [code, setCode] = useState(''), text = code.replace(/\s+/g, ''), wrong = !!text && !/^GLR1\.[\w-]{20,}$/.test(text);
  return <form className="remote-code" onSubmit={async event => { event.preventDefault(); if (text && !wrong && await submit(text)) setCode(''); }}>
    <label className="field"><span>{label}</span><input value={code} autoComplete="off" spellCheck={false} placeholder="以“GLR1.”开头的一段文字" aria-invalid={wrong} onChange={event => setCode(event.target.value)}/>{wrong && <small className="error">连接码格式不正确，请完整复制状态页中的连接码</small>}</label>
    <button className="button primary" disabled={!text || wrong || busy}>{busy ? '正在添加…' : action}</button>{cancel && <button type="button" className="button" onClick={cancel}>取消</button>}
  </form>;
}
const roleNames = { entry: '网页入口', turn: '媒体中转' };
function relayState(relay: RemoteRelayStatus, enabled: boolean): [tone: string, text: string][] {
  const list: [string, string][] = [];
  if (relay.roles.includes('entry')) list.push(relay.entry === 'online' ? ['green', '入口已连接'] : relay.entry === 'rejected' ? ['rose', '密钥不匹配，请更新连接码'] : relay.entry === 'taken' ? ['rose', '入口正被另一台主控端使用'] : relay.entry === 'connecting' ? ['gray', '入口正在连接'] : [enabled ? 'rose' : 'gray', enabled ? '入口未连接' : '启动后连接入口']);
  if (relay.roles.includes('turn')) list.push(relay.turn === 'reachable' ? ['green', '中转可到达'] : relay.turn === 'unreachable' ? ['rose', '中转无法到达，请检查中转程序是否运行及端口转发'] : ['gray', '中转尚未检查']);
  return list;
}
function Relay({ relay, tools }: { relay: RemoteRelayStatus; tools: Tools }) {
  const { remote, call, busy, ask } = tools, [replacing, setReplacing] = useState(false);
  const test = remote.engine.report?.relayTests?.[relay.id], checking = busy === `check:${relay.id}` || test?.status === 'running';
  const lastEntry = relay.roles.includes('entry') && remote.relays.filter(item => item.roles.includes('entry')).length === 1;
  const remove = () => ask({
    title: relay.roles.includes('entry') ? `移除网页入口“${relay.name}”？` : `移除“${relay.name}”？`, confirm: '确认移除', cancel: '取消',
    lines: [relay.roles.includes('entry') ? '远端将暂时无法加入或发送控制操作。' : '需要它中转的人会断开。', ...(lastEntry && remote.enabled ? ['移除后远端协作会停止。'] : [])],
    run: () => call(`remove:${relay.id}`, 'DELETE', `/relays/${relay.id}`),
  });
  return <li className="remote-relay">
    <div className="remote-row-main"><strong title={relay.entryHost || relay.turnHost}>{relay.name}</strong><span>{relay.roles.map(role => <span className="gl-tag" key={role}>{roleNames[role]}</span>)}</span></div>
    <div className="remote-row-state">{relayState(relay, remote.enabled).map(([tone, text]) => <span key={text}><i className={`status-dot ${tone}`}/>{text}</span>)}</div>
    <div className="remote-row-actions">
      {relay.entry === 'rejected' && <button className="button small" onClick={() => setReplacing(true)}>更新连接码</button>}
      <button className="button small" disabled={!!busy || checking} onClick={() => void call(`check:${relay.id}`, 'POST', `/relays/${relay.id}/check`)}>{checking ? '检查中…' : '检查'}</button>
      <button className="button small" disabled={!!busy} onClick={remove}>移除</button>
    </div>
    {(relay.checkedAt || test) && <p className="remote-row-note" role="status">{[relay.turnAddress && `地址：${relay.turnAddress}`, relay.detail, test && (test.status === 'running' ? '正在测试声音能否传输' : test.detail)].filter(Boolean).join(' · ')}</p>}
    {replacing && <div className="remote-row-note"><CodeField label={`“${relay.name}”的新连接码`} action="更新" busy={busy === 'relay'} cancel={() => setReplacing(false)} submit={async code => { const ok = !!await call('relay', 'POST', '/relays', { code }); if (ok) setReplacing(false); return ok; }}/></div>}
  </li>;
}
function Relays({ tools }: { tools: Tools }) {
  const { remote, call, busy, notify } = tools, [adding, setAdding] = useState(false), first = !remote.relays.length;
  const entry = remote.relays.some(relay => relay.roles.includes('entry')), turn = remote.relays.some(relay => relay.roles.includes('turn'));
  const add = async (code: string) => { const before = remote.relays.length, next = await call('relay', 'POST', '/relays', { code }); if (next) { setAdding(false); notify(next.relays.length > before ? '中转机已添加' : '这台中转机已添加过，连接码已更新', 'success'); } return !!next; };
  if (first) return <section className="settings-block" aria-label="中转机"><header><h2>先连接你的中转机</h2><p>主控端不需要公网 IP，也不用改路由器。至少需要一台带网页入口的中转机。</p></header>
    <ol className="remote-steps"><li>在服务器或常开的电脑上运行 guanlan-relay</li><li>在它的状态页复制连接码</li><li>粘贴到这里</li></ol><CodeField label="连接码" action="添加" busy={busy === 'relay'} submit={add}/></section>;
  return <section className="settings-block" aria-label="中转机"><header><h2>中转机</h2><p>网页入口负责打开链接和发送操作；媒体中转在双方无法直连时传声音和画面。</p></header>
    {!entry && <div className="gl-callout" data-tone="warn">还缺网页入口。请在有域名的服务器上运行 guanlan-relay，并粘贴它的连接码。</div>}
    {entry && !turn && <div className="gl-callout" data-tone="warn">没有媒体中转，部分网络下可能听不到声音。</div>}
    <ul className="remote-list">{remote.relays.map(relay => <Relay key={relay.id} relay={relay} tools={tools}/>)}</ul>
    {adding ? <CodeField label="连接码" action="添加" busy={busy === 'relay'} submit={add} cancel={() => setAdding(false)}/> : <div><button className="text-button" onClick={() => setAdding(true)}>添加中转机</button></div>}
  </section>;
}

/* ---------- people ---------- */
const prepareRights: RemoteCapability[] = ['preview', 'ticker', 'match', 'replay', 'mix'];
function Rights({ link, tools, airFull }: { link: RemoteLink; tools: Tools; airFull: boolean }) {
  const { call, busy, ask } = tools, caps = link.capabilities, name = useId();
  const save = (next: RemoteCapability[]) => call(`rights:${link.id}`, 'PATCH', `/links/${link.id}`, { capabilities: next });
  /** What the audience hears or sees changes at once, so an online person needs a second look. */
  const change = (next: RemoteCapability[], title: string, line: string) => { if (link.online) ask({ title, lines: [line], confirm: '确定', cancel: '取消', run: () => save(next) }); else void save(next); };
  const audio = caps.includes('air') ? 'air' : caps.includes('voice') ? 'voice' : 'none';
  const setAudio = (next: 'none' | 'voice' | 'air') => {
    const rest = caps.filter(cap => cap !== 'voice' && cap !== 'air'), list: RemoteCapability[] = [...rest, ...(next === 'none' ? [] : ['voice' as const]), ...(next === 'air' ? ['air' as const] : [])];
    if (next === 'air') change(list, `让“${link.name}”的声音进节目？`, '对方开麦时，观众会立即听到。');
    else if (audio === 'air') change(list, `让“${link.name}”的声音退出节目？`, '他的声音会从节目中消失。'); else void save(list);
  };
  return <div className="remote-rights">
    <fieldset disabled={!!busy}><legend>声音</legend>{([['none', '不通话', '只看画面，不说话'], ['voice', '仅通话', '其他人能听到，观众听不到'], ['air', '通话并进节目', '观众也能听到，并在混音台占一路']] as const).map(([id, label, detail]) => <label key={id}><input type="radio" name={name} checked={audio === id} disabled={id === 'air' && audio !== 'air' && airFull} onChange={() => setAudio(id)}/><span>{label}<small>{detail}</small></span></label>)}</fieldset>
    {link.kind === 'director' && <><fieldset disabled={!!busy}><legend>准备内容</legend>{prepareRights.map(cap => <label key={cap}><input type="checkbox" checked={caps.includes(cap)} onChange={event => void save(event.target.checked ? [...caps, cap] : caps.filter(item => item !== cap))}/><span>{remoteCapabilities[cap].label}<small>{remoteCapabilities[cap].detail}</small></span></label>)}</fieldset>
      <fieldset disabled={!!busy}><legend>直接影响播出</legend><label><input type="checkbox" checked={caps.includes('take')} onChange={event => event.target.checked ? change([...caps, 'take'], `允许“${link.name}”切换节目？`, '对方可以把待播内容切入节目，观众会立即看到。') : void save(caps.filter(item => item !== 'take'))}/><span>{remoteCapabilities.take.label}<small>{remoteCapabilities.take.detail}</small></span></label></fieldset></>}
    <p className="muted">推流开关、推流码、OBS 设置和软件更新只能在主控端操作。</p>
    {airFull && audio !== 'air' && <p className="muted">节目声音通道已满（{REMOTE_MAX_AIR} / {REMOTE_MAX_AIR}），请先取消其他解说的进节目权限或删除离线人员。</p>}
  </div>;
}
function Person({ link, tools, airFull, fresh, copy, manual }: { link: RemoteLink; tools: Tools; airFull: boolean; fresh: boolean; copy: (link: RemoteLink) => Promise<void>; manual: boolean }) {
  const { call, busy, ask } = tools, [open, setOpen] = useState(false), menu = useId(), media = link.media;
  const preset = remotePresets[link.preset], adjusted = [...link.capabilities].sort().join() !== [...preset.capabilities].sort().join(), voice = link.capabilities.includes('voice');
  const path = media?.state === 'connected' ? [`${media.path === 'relay' ? '中转' : '直连'}${media.rttMs === undefined ? '' : ` ${media.rttMs} ms`}`, media.delayMs !== undefined && `画面延迟 ${media.delayMs} ms`].filter(Boolean).join(' · ') : '通话正在接通';
  const gone = isOnAir(link) ? ['他的声音会从节目中消失。'] : [];
  const hide = () => document.getElementById(menu)?.hidePopover();
  return <li className="remote-person" data-fresh={fresh}>
    <div className="remote-row-main"><strong title={link.name}>{link.name}</strong><span><span className="gl-tag">{preset.label}{adjusted && '（已调整）'}</span>{link.slot && <span className="gl-tag">远端解说 {link.slot}</span>}</span></div>
    <div className="remote-row-state">
      <span><i className={`status-dot ${link.online ? media?.state === 'connected' ? 'green' : 'amber' : 'gray'}`}/>{link.online ? path : link.boundAt ? `离线${link.lastSeenAt ? ` · ${ago(link.lastSeenAt)}` : ''}` : '未打开链接'}</span>
      {link.online && voice && <span className="remote-voice">{link.blocked ? '已被禁麦' : link.micMuted ? '已自静音' : <span className="remote-voice-level" role="img" aria-label="说话电平"><span style={{ transform: `scaleX(${media?.level ?? 0})` }}/></span>}</span>}
    </div>
    <div className="remote-row-actions">
      <button className="button small" disabled={!link.url} title={link.url ? undefined : '重启软件后无法再次复制原链接。需要重新发送时，请换新链接'} onClick={() => void copy(link)}><Copy size={13}/>复制链接</button>
      {voice && <button className="button small" aria-pressed={!!link.blocked} disabled={!!busy} title="同时切断此人的通话与节目声音" onClick={() => void call(`mute:${link.id}`, 'POST', `/links/${link.id}/mute`, { muted: !link.blocked })}>{link.blocked ? <Mic size={13}/> : <MicOff size={13}/>}{link.blocked ? '解除禁麦' : '禁麦'}</button>}
      <button className="button small" aria-expanded={open} onClick={() => setOpen(!open)}>权限</button>
      <button className="button small" popoverTarget={menu}>更多<ChevronDown size={13}/></button>
      <div id={menu} popover="auto" className="broadcast-popover remote-more"><strong>{link.name}</strong>
        <button className="button" onClick={() => { hide(); ask({ title: `为“${link.name}”换新链接？`, lines: ['旧链接会立即失效，正在使用它的人会断开。', ...gone], confirm: '换新并复制', cancel: '取消', run: async () => { const next = await call(`renew:${link.id}`, 'POST', `/links/${link.id}/renew`), renewed = next?.links.find(item => item.id === link.id); if (renewed) await copy(renewed); } }); }}>换新链接</button>
        <button className="button danger" onClick={() => { hide(); ask({ title: `删除“${link.name}”？`, lines: [link.online ? `删除后链接失效，${link.name}会断开。` : `删除后链接失效，${link.name}将无法再用原链接加入。`, ...gone], confirm: '确认删除', cancel: '取消', run: () => call(`delete:${link.id}`, 'DELETE', `/links/${link.id}`) }); }}><Trash2 size={13}/>删除</button></div>
    </div>
    {manual && link.url && <div className="remote-row-note"><label className="field"><span>自动复制失败，请手动选中复制</span><input readOnly value={link.url} onFocus={event => event.target.select()} autoFocus/></label></div>}
    {open && <Rights link={link} tools={tools} airFull={airFull}/>}
  </li>;
}
function People({ tools }: { tools: Tools }) {
  const { remote, call, busy, notify } = tools, [name, setName] = useState(''), [preset, setPreset] = useState<RemotePreset>('commentator'), [fresh, setFresh] = useState(''), [manual, setManual] = useState('');
  const { links } = remote, air = links.filter(link => link.slot).length, airFull = air >= REMOTE_MAX_AIR, entry = remote.relays.some(relay => relay.roles.includes('entry'));
  const full = airFull && remotePresets[preset].capabilities.includes('air');
  const copy = async (link: RemoteLink) => { try { await navigator.clipboard.writeText(link.url!); setManual(''); notify(`链接已复制，发给${link.name}即可`, 'success'); } catch { setManual(link.id); } };
  const create = async () => {
    const known = new Set(links.map(link => link.id)), next = await call('link', 'POST', '/links', { name: name.trim(), preset }), link = next?.links.find(item => !known.has(item.id));
    if (!link) return; setName(''); setFresh(link.id); setTimeout(() => setFresh(''), 2000); await copy(link);
  };
  return <section className="settings-block" aria-label="远端人员"><header><h2>远端人员<small className="remote-count">在线 {links.filter(link => link.online).length} / {REMOTE_MAX_ONLINE} · 解说通道 {air} / {REMOTE_MAX_AIR}</small></h2><p>每条链接只给一个人用，绑定对方第一次打开它的设备。</p></header>
    <form className="remote-invite" onSubmit={event => { event.preventDefault(); void create(); }}>
      <label className="field"><span>名字</span><input value={name} maxLength={40} onChange={event => setName(event.target.value)}/></label>
      <label className="field"><span>席位</span><select value={preset} onChange={event => setPreset(event.target.value as RemotePreset)}>{(['commentator', 'director', 'data', 'subtitle', 'replay'] as const).map(id => <option key={id} value={id}>{remotePresets[id].label}</option>)}</select></label>
      <button className="button primary" disabled={!name.trim() || !entry || full || !!busy}>{busy === 'link' ? '正在生成…' : '生成链接'}</button>
    </form>
    {!entry ? <p className="settings-note">先添加带网页入口的中转机，再生成链接</p> : full && <p className="settings-note">节目声音通道已满（{REMOTE_MAX_AIR} / {REMOTE_MAX_AIR}），请先取消其他解说的进节目权限或删除离线人员。</p>}
    {links.length ? <ul className="remote-list">{links.map(link => <Person key={link.id} link={link} tools={tools} airFull={airFull} fresh={fresh === link.id} copy={copy} manual={manual === link.id}/>)}</ul>
      : <div className="empty-state"><strong>还没有远端人员</strong><p>填写名字并选择席位，生成专属链接发给对方即可加入。</p></div>}
  </section>;
}

/* ---------- call and return picture ---------- */
function Delay({ value, reason, save }: { value: number; reason: string; save: (ms: number) => void }) {
  const [text, setText] = useState(String(value)), editing = useRef(false);
  useEffect(() => { if (!editing.current) setText(String(value)); }, [value]);
  const commit = () => { if (!editing.current) return; editing.current = false; const next = Math.max(0, Math.min(500, Math.round((Number(text) || 0) / 10) * 10)); setText(String(next)); if (next !== value) save(next); };
  return <label className="field remote-delay-field"><span>节目延后（毫秒）</span><input type="number" min={0} max={500} step={50} value={text} disabled={!!reason} onChange={event => { editing.current = true; setText(event.target.value); }} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') commit(); }}/>
    <small>{reason || '让节目画面和声音等一等远端解说。参考上方人员的“画面延迟”填写相近数值，0 表示不延后。'}</small></label>;
}
function CallSettings({ tools, engine }: { tools: Tools; engine: ObsEngineStatus | null }) {
  const { remote, call } = tools, { settings } = remote, report = remote.engine.report, devices = report?.devices ?? [];
  const save = (patch: Partial<RemoteSettings>) => void call('settings', 'PATCH', '/settings', patch);
  const receiving = remote.links.filter(link => link.online).length, rate = settings.returnQuality === '720p' ? 2.5 : 1;
  const uplink = settings.returnQuality === 'off' ? '仅通话约需上行 1 Mbps 以内' : receiving ? `${receiving} 人在线约需上行 ${(receiving * rate).toFixed(1).replace('.0', '')} Mbps` : `当前无人在线（每人约需 ${rate} Mbps）`;
  const outputs = devices.filter(device => device.kind === 'output'), usable = (label: string) => !/CABLE Input|VB-Audio/i.test(label);
  const missing = (id: string, kind: 'input' | 'output') => !!id && !devices.some(device => device.kind === kind && device.id === id);
  const active = engine?.streamActive || engine?.recordActive || engine?.virtualCamActive || engine?.companionAudio?.active;
  const delayReason = !engine?.connected ? '连接 OBS 引擎后可调整' : active ? '停止 RTMP、伴侣音画和录制后可调整' : '';
  const capture = report?.capture, trouble = remote.enabled && receiving > 0 && settings.returnQuality !== 'off' && capture && (capture.state === 'failed' ? settings.returnSource === 'game' ? '未找到比赛窗口，暂时无法发送画面' : '暂时取不到节目画面，正在重试' : capture.mode === 'snapshot' ? '暂时无法高帧率采集，正以低帧率发送' : settings.gameAudio && !capture.gameAudio && capture.state === 'running' ? '没有取到比赛声音，远端只能听到通话' : '');
  return <section className="settings-block" aria-label="通话与返送"><header><h2>通话与返送</h2><p>改动立即生效。</p></header>
    {trouble && <div className="gl-callout" data-tone="warn" role="status">{trouble}</div>}
    <div className="remote-settings-grid">
      <label className="field"><span>返送画面</span><select value={settings.returnSource} disabled={settings.returnQuality === 'off'} onChange={event => save({ returnSource: event.target.value as RemoteSettings['returnSource'] })}><option value="program">节目画面</option><option value="game">比赛窗口</option></select><small>{settings.returnSource === 'program' && settings.programDelayMs > 0 ? '节目已延后，节目画面也会晚到。解说需要实时画面时请选比赛窗口。' : '远端看到的画面'}</small></label>
      <label className="field"><span>清晰度</span><select value={settings.returnQuality} onChange={event => save({ returnQuality: event.target.value as RemoteSettings['returnQuality'] })}><option value="720p">720p</option><option value="480p">480p</option><option value="off">不发送画面</option></select><small>{uplink}</small></label>
      <label className="field"><span>主控端麦克风</span><select value={settings.talkbackDevice} onChange={event => save({ talkbackDevice: event.target.value })}><option value="">不使用</option>{missing(settings.talkbackDevice, 'input') && <option value={settings.talkbackDevice}>原设备暂不可用</option>}{devices.filter(device => device.kind === 'input').map(device => <option key={device.id} value={device.id}>{device.label}</option>)}</select><small>选中后，远端能听到你说话。这一路不进节目。</small></label>
      <label className="field"><span>主控端监听</span><select value={settings.monitorDevice} onChange={event => save({ monitorDevice: event.target.value })}><option value="">不监听</option>{missing(settings.monitorDevice, 'output') && <option value={settings.monitorDevice}>原设备暂不可用</option>}{outputs.map(device => { const captured = device.isDefault || !usable(device.label); return <option key={device.id} value={device.id} disabled={captured}>{device.label}{captured ? '（节目采集中，不可选）' : ''}</option>; })}</select>
        <small>{outputs.length > 0 && !outputs.some(device => !device.isDefault && usable(device.label)) ? '未检测到独立耳机，插入另一副耳机后再选' : '选一个独立耳机听远端说话。正被节目采集的输出设备不可选，避免远端声音重复进入节目。'}</small></label>
    </div>
    {!devices.length && <p className="settings-note">{remote.enabled ? '正在读取声音设备' : '启动远端协作后可以选择声音设备'}</p>}
    <div className="remote-checks">
      <label><input type="checkbox" checked={settings.gameAudio} onChange={event => save({ gameAudio: event.target.checked })}/><span>返送比赛声音<small>远端会听到这台电脑默认输出设备的声音，包括比赛和系统提示音。不影响节目输出。</small></span></label>
      <label data-off={!settings.monitorDevice}><input type="checkbox" checked={settings.monitorGame} disabled={!settings.monitorDevice} onChange={event => save({ monitorGame: event.target.checked })}/><span>监听里加入比赛声音</span></label>
    </div>
    <Delay value={settings.programDelayMs} reason={delayReason} save={programDelayMs => save({ programDelayMs })}/>
  </section>;
}

export function RemoteWorkspace({ notify, active: selected }: { notify: Notify; active: boolean }) {
  const active = usePageVisible() && selected;
  const remote = useRemoteHost(), [busy, setBusy] = useState(''), [error, setError] = useState(''), [question, setQuestion] = useState<Question>(), [engine, setEngine] = useState<ObsEngineStatus | null>(null);
  useEffect(() => {
    if (!active) return; let stopped = false;
    const refresh = () => { if (!document.hidden) void api<ObsEngineStatus>('/api/obs/engine').then(next => { if (!stopped) setEngine(next); }).catch(() => { if (!stopped) setEngine(null); }); };
    refresh(); const timer = setInterval(refresh, 3000); return () => { stopped = true; clearInterval(timer); };
  }, [active]);
  const call: Call = async (key, method, path, body) => {
    setBusy(key); setError('');
    try { const next = await api<RemoteSnapshot>(`/api/remote${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); publishRemote(next); return next; }
    catch (e) { setError(e instanceof Error ? e.message : '操作未完成'); return undefined; }
    finally { setBusy(''); }
  };
  if (!remote) return <section className="settings-block"><header><h2>远端协作</h2><p role="status">正在读取远端协作状态，请在主控端本机打开此页。</p></header></section>;
  const health = remoteHealth(remote), online = remote.links.filter(link => link.online).length, entry = remote.relays.some(relay => relay.roles.includes('entry'));
  const stop = () => { const run = () => call('stop', 'POST', '/stop', {}); if (online) setQuestion({ title: '停止远端协作？', lines: [`停止后，在线的 ${online} 人会断开。${remote.links.some(isOnAir) ? '解说声音会从节目中消失。' : ''}`], confirm: '停止并断开', cancel: '继续协作', run }); else void run(); };
  const tools: Tools = { remote, call, busy, notify, ask: setQuestion };
  return <div className="remote-host">
    <section className="remote-host-status" aria-label="远端协作状态"><i className={`status-dot ${remote.enabled ? health.tone : 'gray'}`}/><p role="status"><strong>{remote.enabled ? health.label : '未启动'}</strong>{remote.enabled ? health.detail : '启动后，远端才能通过链接加入'}</p>
      {remote.enabled ? <button className="button" disabled={busy === 'stop'} onClick={stop}>{busy === 'stop' ? '正在停止…' : '停止'}</button> : <button className="button primary" disabled={!entry || busy === 'start'} title={entry ? undefined : '先添加带网页入口的中转机'} onClick={() => void call('start', 'POST', '/start', {})}>{busy === 'start' ? '正在连接…' : '启动远端协作'}</button>}</section>
    {error && <p className="gl-callout" data-tone="error" role="alert">{error}</p>}
    <Relays tools={tools}/><People tools={tools}/><CallSettings tools={tools} engine={engine}/>
    <section className="settings-block"><details className="remote-activity"><summary>协作记录</summary>{remote.activity.length ? <ul>{remote.activity.slice(0, 50).map(item => <li key={item.id} data-ok={item.ok}><time>{new Date(item.at).toLocaleTimeString('zh-CN')}</time><strong>{item.name}</strong><span>{item.text}{!item.ok && '（未完成）'}</span></li>)}</ul> : <p className="muted">还没有记录</p>}</details></section>
    {question && <Confirm question={question} close={() => setQuestion(undefined)}/>}
  </div>;
}
