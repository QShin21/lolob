import { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { productionKey, programState } from '../../shared/production';
import type { ReplayClip } from '../../shared/production-types';
import type { RemoteAudioBus, RemoteCapability, RemoteView } from '../../shared/remote';
import type { StateContext } from '../../shared/types';
import { getTeam, time } from '../lib';
import { useConfigDraft } from '../useConfigDraft';

export type PanelContext = StateContext & {
  connected: boolean;
  /** Same as send, for places that show the reason next to the button. */
  quiet: StateContext['send'];
  control: (command: Record<string, unknown>) => Promise<void>;
  console?: RemoteView['console'];
  caps: RemoteCapability[];
};
type EditorProps = { ctx: PanelContext; onDirty: (dirty: boolean) => void };

function useWork() {
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), active = useRef(false);
  const run = async (label: string, work: () => Promise<unknown>) => {
    if (active.current) return false;
    active.current = true; setBusy(label); setError('');
    try { await work(); return true; } catch (e) { setError(e instanceof Error ? e.message : '操作未完成'); return false; }
    finally { active.current = false; setBusy(''); }
  };
  return { busy, error, run };
}

/** Saves only what this person changed, against the configuration they started from. */
function useEditor<T extends object>(incoming: T, ctx: PanelContext, onDirty: (dirty: boolean) => void, save: (patch: Partial<T>, version: number | undefined) => Promise<void>) {
  const editor = useConfigDraft(incoming, ctx.state.production?.configVersion), work = useWork();
  useEffect(() => onDirty(editor.dirty), [editor.dirty]);
  const submit = () => work.run('save', () => save(editor.localPatch, editor.baseVersion.current));
  const bar = <>
    {editor.conflict && <div className="gl-callout" data-tone="warn" role="alert"><p>配置已被其他人更新，本地输入已保留。请核对最新内容后再决定是否保存。</p>
      <button className="button small" onClick={editor.discard}>采用最新内容</button><button className="button small" onClick={editor.rebase}>已核对，保留我的修改</button></div>}
    {work.error && <p className="error" role="alert">{work.error}</p>}
    <div className="save-bar" role="status"><span>{editor.dirty ? '有未保存的修改' : '与待播内容一致'}</span>
      <button className="button" disabled={!editor.dirty || !!work.busy} onClick={editor.discard}>放弃修改</button>
      <button className="button primary" disabled={!editor.dirty || editor.conflict || !!work.busy || !ctx.connected} onClick={() => void submit()}>{work.busy ? '保存中…' : '保存到待播'}</button></div>
  </>;
  return { ...editor, bar };
}

export function TickerPanel({ ctx, onDirty }: EditorProps) {
  const { state } = ctx, onAir = programState(state).overlay;
  const editor = useEditor({ ticker: state.overlay.ticker, tickerText: state.overlay.tickerText }, ctx, onDirty, (patch, expectedConfigVersion) => ctx.quiet({ type: 'set-overlay', patch, expectedConfigVersion }));
  return <div className="remote-form">
    <p className="remote-onair-text"><span className="bus-tag pgm">PGM</span>{onAir.ticker ? onAir.tickerText || '字幕内容为空' : '节目中没有字幕'}</p>
    <label className="field"><span>待播字幕</span><textarea rows={3} maxLength={500} value={editor.draft.tickerText} onChange={event => editor.setDraft(d => ({ ...d, tickerText: event.target.value }))}/></label>
    <label className="remote-check"><input type="checkbox" checked={editor.draft.ticker} onChange={event => editor.setDraft(d => ({ ...d, ticker: event.target.checked }))}/><span>显示滚动字幕</span></label>
    {editor.bar}
  </div>;
}

export function MatchPanel({ ctx, onDirty }: EditorProps) {
  const { match } = ctx.state;
  const editor = useEditor({ title: match.title, subtitle: match.subtitle, blueScore: match.blueScore, redScore: match.redScore }, ctx, onDirty, (patch, expectedConfigVersion) => ctx.quiet({ type: 'set-match', patch, expectedConfigVersion }));
  const text = (key: 'title' | 'subtitle', label: string) => <label className="field"><span>{label}</span><input maxLength={120} value={editor.draft[key]} onChange={event => editor.setDraft(d => ({ ...d, [key]: event.target.value }))}/></label>;
  const score = (side: 'blue' | 'red') => <label className="field"><span className={`${side}-text`}>{getTeam(ctx.state, side)?.name || (side === 'blue' ? '蓝方' : '红方')} 大比分</span><input type="number" min={0} max={9} value={editor.draft[`${side}Score`]} onChange={event => editor.setDraft(d => ({ ...d, [`${side}Score`]: Math.max(0, Math.min(9, Math.trunc(Number(event.target.value)) || 0)) }))}/></label>;
  return <div className="remote-form"><div className="form-grid">{text('title', '比赛标题')}{text('subtitle', '副标题')}{score('blue')}{score('red')}</div>{editor.bar}</div>;
}

function Clip({ clip, ctx, onDirty }: { clip: ReplayClip; ctx: PanelContext; onDirty: (dirty: boolean) => void }) {
  const incoming = { inPoint: clip.inPoint, outPoint: clip.outPoint, audio: clip.audio };
  const editor = useConfigDraft(incoming, 0), { draft } = editor, work = useWork();
  useEffect(() => { onDirty(editor.dirty); return () => onDirty(false); }, [editor.dirty]);
  const current = clip.key === productionKey(programState(ctx.state)), playing = ctx.console?.playback?.id === clip.id;
  const invalid = !(draft.inPoint >= 0 && draft.outPoint <= clip.duration && draft.outPoint > draft.inPoint);
  const off = !!work.busy || !ctx.connected || playing, point = (key: 'inPoint' | 'outPoint', label: string) => <label className="field"><span>{label}（秒）</span><input type="number" step={0.1} min={0} max={clip.duration} value={draft[key]} onChange={event => editor.setDraft(d => ({ ...d, [key]: Number(event.target.value) }))}/></label>;
  return <article className="remote-clip">
    <header><strong title={clip.title}>{clip.title}</strong>{playing ? <span className="gl-tag" data-tone="pgm">正在播出 · 剩余 {Math.ceil(ctx.console!.playback!.remainingSeconds)} 秒</span> : <small>{time(clip.duration)} · {clip.status === 'saved' ? '等待预监' : clip.status === 'ready' ? '预监就绪' : '已播出过'}{current ? '' : ' · 其他局'}</small>}</header>
    <div className="remote-clip-edit">{point('inPoint', '入点')}{point('outPoint', '出点')}
      <label className="field"><span>声音</span><select value={draft.audio} onChange={event => editor.setDraft(d => ({ ...d, audio: event.target.value as ReplayClip['audio'] }))}><option value="original">片段原声</option><option value="commentary">现场解说</option></select></label></div>
    {(work.error || invalid) && <p className="error" role="alert">{work.error || '出点要晚于入点，并且不超过片段长度'}</p>}
    <div className="inline-buttons">
      <button className="button small" disabled={off || !editor.dirty || invalid} onClick={() => void work.run('edit', () => ctx.control({ action: 'edit-clip', id: clip.id, ...draft }))}>{work.busy === 'edit' ? '保存中…' : '保存剪辑'}</button>
      <button className="button small" disabled={off || !current || editor.dirty} onClick={() => void work.run('prepare', () => ctx.control({ action: 'prepare-clip', id: clip.id }))}>{work.busy === 'prepare' ? '准备中…' : '放入预监'}</button>
      {ctx.caps.includes('take') && <button className="button small danger" disabled={off || !current || editor.dirty || clip.status === 'saved'} onClick={() => void work.run('play', () => ctx.control({ action: 'play-clip', id: clip.id }))}>{work.busy === 'play' ? '切入中…' : '切入片段'}</button>}
    </div>
  </article>;
}

export function ReplayPanel({ ctx, onDirty }: EditorProps) {
  const [title, setTitle] = useState(''), [note, setNote] = useState(''), [all, setAll] = useState(false), work = useWork(), edits = useRef(new Set<string>());
  const p = ctx.state.production!, key = productionKey(programState(ctx.state)), active = ctx.console?.bufferActive;
  const clips = [...p.clips].reverse().filter(clip => all || clip.key === key), others = p.clips.length - p.clips.filter(clip => clip.key === key).length;
  const mark = (kind: 'danger' | 'highlight' | 'objective') => void work.run('mark', () => ctx.quiet({ type: 'production', command: { op: 'mark', kind, text: note.trim() } })).then(ok => { if (ok) setNote(''); });
  return <div className="remote-form">
    <div className="remote-inline-form"><label className="field"><span>片段标题</span><input maxLength={120} placeholder="例如 23:40 大龙团战" value={title} onChange={event => setTitle(event.target.value)}/></label>
      <button className="button primary" disabled={!active || !!work.busy || !ctx.connected} onClick={() => void work.run('save', () => ctx.control({ action: 'save-clip', ...(title.trim() ? { title: title.trim() } : {}) })).then(ok => { if (ok) setTitle(''); })}>{work.busy === 'save' ? '保存中…' : '保存刚才的片段'}</button></div>
    {!active && <p className="muted">{active === false ? '主控端还没有启动回放缓冲，启动后才能保存片段' : '回放缓冲状态待主控端确认'}</p>}
    <div className="remote-inline-form"><label className="field"><span>给主控端的标记</span><input maxLength={200} value={note} onChange={event => setNote(event.target.value)}/></label>
      {(['highlight', 'danger', 'objective'] as const).map((kind, index) => <button key={kind} className="button" disabled={!note.trim() || !!work.busy || !ctx.connected} onClick={() => mark(kind)}>{['精彩', '危险', '资源'][index]}</button>)}</div>
    {work.error && <p className="error" role="alert">{work.error}</p>}
    <div className="remote-clips">{clips.map(clip => <Clip key={clip.id} clip={clip} ctx={ctx} onDirty={dirty => { if (dirty) edits.current.add(clip.id); else edits.current.delete(clip.id); onDirty(edits.current.size > 0); }}/>)}
      {!clips.length && <p className="muted">本局还没有片段</p>}</div>
    {others > 0 && <button className="text-button" onClick={() => setAll(!all)}>{all ? '只看本局' : `显示其他局的 ${others} 个片段`}</button>}
    <p className="muted">远端不能预览片段画面，入点和出点请与主控端核对。</p>
  </div>;
}

function Bus({ bus, ctx }: { bus: RemoteAudioBus; ctx: PanelContext }) {
  const [db, setDb] = useState(bus.db ?? 0), editing = useRef(false), work = useWork();
  useEffect(() => { if (!editing.current) setDb(bus.db ?? 0); }, [bus.db]);
  const off = !bus.available || !ctx.connected, commit = () => { if (!editing.current) return; void work.run('db', () => ctx.control({ action: 'audio', name: bus.name, db })).then(ok => { editing.current = false; if (!ok) setDb(bus.db ?? 0); }); };
  const level = bus.peakDb === undefined ? 0 : Math.max(0, Math.min(1, (bus.peakDb + 60) / 60));
  return <li className="remote-bus"><strong title={bus.label}>{bus.label}<small>{!bus.available ? bus.slot ? '离线' : '未接入' : bus.muted ? '已静音' : '送往节目'}</small></strong>
    <input type="range" aria-label={`${bus.label} 音量`} min={-60} max={6} step={0.5} disabled={off || bus.db === undefined} value={db} onChange={event => { editing.current = true; setDb(Number(event.target.value)); }} onPointerUp={commit} onKeyUp={commit} onBlur={commit}/>
    <output className="gl-num">{bus.db === undefined ? '—' : `${db.toFixed(1)} dB`}</output>
    <span className="remote-level" aria-hidden="true"><span style={{ transform: `scaleX(${level})` }}/></span>
    <button className="button small" aria-pressed={!!bus.muted} disabled={off || !!work.busy} onClick={() => void work.run('mute', () => ctx.control({ action: 'audio', name: bus.name, muted: !bus.muted }))}>{bus.muted ? <VolumeX size={14}/> : <Volume2 size={14}/>}{bus.muted ? '取消静音' : '静音'}</button>
    {work.error && <p className="error" role="alert">{work.error}</p>}
  </li>;
}
export function MixPanel({ ctx }: { ctx: PanelContext }) {
  const audio = ctx.console?.audio ?? [];
  return <div className="remote-form"><p className="muted">增益和静音立即影响节目。</p>{audio.length ? <ul className="remote-buses">{audio.map(bus => <Bus key={bus.name} bus={bus} ctx={ctx}/>)}</ul> : <p className="muted">主控端连接 OBS 后显示各路声音</p>}</div>;
}
