import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { BroadcastAction, BroadcastState, Match } from '../../../shared/types';
import type { Tournament, TournamentEntry } from '../../../shared/tournament-types';
import { matchLoaded, roundName } from '../../../shared/tournament-edit';
import type { ArrangementPreview } from '../../../shared/tournament-arrange';

/** What every part of the tournament centre works with. */
export interface Desk {
  state: BroadcastState;
  event: Tournament;
  matches: Match[];
  locked: Set<string>;
  now: number;
  /** Seat may prepare the event. */
  canEdit: boolean;
  /** Seat also holds programme control. */
  canDirect: boolean;
  busy: boolean;
  /** Resolves to an error text, or to undefined once the action is stored. */
  run: (action: BroadcastAction, message: string) => Promise<string | undefined>;
  teamName: (id?: string) => string;
  open: (matchId: string) => void;
  /** Unsaved input per match and team, kept while another one is looked at. */
  drafts: Map<string, { value: unknown; print: string }>;
}

export const localDate = (value: string | number) => {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
};
export const dateText = (value: string | number) => new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export const timeText = (value: string | number) => new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
/** Keys are plain dates, so they are read as such and never shifted by a time zone. */
export const dayText = (key: string) => { const [y, m, d] = key.split('-').map(Number); return `${m} 月 ${d} 日 ${weekdays[new Date(y, m - 1, d).getDay()]}`; };

export const matchNumber = (m: Match) => `第 ${m.tournament!.order + 1} 场`;
export const sourceOf = (m: Match, side: 'blue' | 'red'): TournamentEntry => {
  const meta = m.tournament!, slot = meta.sidesSwapped ? (side === 'blue' ? 'red' : 'blue') : side;
  return meta.override?.[slot] ?? meta[slot];
};
export const entryKey = (e: TournamentEntry) => e.kind === 'team' ? `team:${e.teamId}` : e.kind === 'winner' || e.kind === 'loser' ? `${e.kind}:${e.matchId}` : e.kind === 'rank' ? `rank:${e.group}:${e.rank}` : e.kind;
export function entryText(e: TournamentEntry, desk: Pick<Desk, 'matches' | 'teamName'>) {
  if (e.kind === 'team') return desk.teamName(e.teamId);
  if (e.kind === 'bye') return '轮空';
  if (e.kind === 'rank') return `${e.group} 组第 ${e.rank} 名`;
  if (e.kind === 'swiss') return '上一轮结束后配对';
  const source = desk.matches.find(m => m.id === e.matchId);
  return source ? `${matchNumber(source)}${e.kind === 'winner' ? '胜者' : '败者'}` : '待定';
}
export function sideText(m: Match, side: 'blue' | 'red', desk: Pick<Desk, 'matches' | 'teamName'>) {
  const id = m[`${side}TeamId`];
  return id ? desk.teamName(id) : m.tournament!.state === 'bye' ? '轮空' : entryText(sourceOf(m, side), desk);
}
export const winnerSide = (m: Match) => !m.tournament!.winnerTeamId ? undefined : m.tournament!.winnerTeamId === m.blueTeamId ? 'blue' : 'red';
export const hasScore = (m: Match) => m.tournament!.state === 'complete' || m.status === 'live' || m.blueScore + m.redScore > 0;

export type MatchPhase = 'waiting' | 'ready' | 'live' | 'done' | 'none';
export function matchPhase(state: BroadcastState, m: Match): { phase: MatchPhase; text: string } {
  const meta = m.tournament!;
  if (meta.state === 'bye') return { phase: 'none', text: '轮空' };
  if (meta.state === 'skipped') return { phase: 'none', text: '无需进行' };
  if (meta.state === 'complete') return { phase: 'done', text: meta.walkoverTeamId ? '退赛判负' : meta.manualResult?.forfeit ? '弃权判负' : '已完赛' };
  if (m.status === 'live') return { phase: 'live', text: '进行中' };
  if (meta.state === 'ready') return matchLoaded(state, m) ? { phase: 'live', text: '已载入' } : { phase: 'ready', text: '可开赛' };
  return { phase: 'waiting', text: '等待前序赛果' };
}
export function PhaseText({ state, match }: { state: BroadcastState; match: Match }) {
  const { phase, text } = matchPhase(state, match);
  return <span className="tc-phase" data-phase={phase}>{text}</span>;
}
/** Matches shown under one label: brackets by round, everything else by its own name. */
export const roundText = (m: Match) => m.tournament!.stage === 'extra' ? m.tournament!.label ?? roundName(m) : roundName(m);

/**
 * Remembers the version an edit was based on. Until something is typed the panel follows the event,
 * so another seat's save never interrupts anyone who is only looking.
 */
export function useBaseVersion(current: number | undefined, dirty: boolean) {
  const base = useRef(current);
  if (!dirty) base.current = current;
  return { version: base.current, stale: dirty && base.current !== current };
}
/**
 * Unsaved input that survives leaving a match or a team. An empty draft is forgotten.
 * `stored` describes the saved values it edits. It is remembered with the draft, so a change made
 * by another seat in the meantime is noticed even after coming back.
 */
export function useDraft<T extends object>(desk: Desk, key: string, stored: unknown) {
  const print = JSON.stringify(stored), kept = desk.drafts.get(key), [value, setValue] = useState<Partial<T>>(() => kept?.value as Partial<T> ?? {});
  const set = (next: Partial<T>) => { if (Object.keys(next).length) desk.drafts.set(key, { value: next, print: desk.drafts.get(key)?.print ?? print }); else desk.drafts.delete(key); setValue(next); };
  return [value, set, !!kept && kept.print !== print] as const;
}
export function StaleNote({ reload }: { reload: () => void }) {
  return <div className="tc-note" data-tone="warn" role="alert"><span>其他席位刚更新了赛事。</span><button type="button" className="button small" onClick={reload}>放弃修改并载入最新</button></div>;
}
export const ErrorNote = ({ text }: { text?: string }) => text ? <p className="tc-note" data-tone="error" role="alert">{text}</p> : null;

export function Dialog({ title, wide, onClose, children }: { title: string; wide?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const dialog = ref.current!; dialog.showModal(); return () => dialog.close(); }, []);
  return <dialog ref={ref} className="tc-dialog" data-wide={wide || undefined} aria-labelledby={id} onCancel={e => { e.preventDefault(); onClose(); }}>
    <header><h2 id={id} className="gl-title">{title}</h2><button type="button" className="icon-button" aria-label="关闭" onClick={onClose}><X size={16} /></button></header>
    {children}
  </dialog>;
}

/** A button that opens a list of commands. Closes on choice, Escape and clicks elsewhere. */
export function Menu({ label, name, children, disabled }: { label: ReactNode; name?: string; children: ReactNode; disabled?: boolean }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away); document.addEventListener('focusin', away);
    box.current?.querySelector<HTMLElement>('.tc-menu-list :is(button, a):not(:disabled)')?.focus();
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('focusin', away); };
  }, [open]);
  function move(e: React.KeyboardEvent) {
    if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); box.current?.querySelector('button')?.focus(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...box.current!.querySelectorAll<HTMLElement>('.tc-menu-list :is(button, a):not(:disabled)')];
    if (!open) { setOpen(true); e.preventDefault(); return; }
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus(); e.preventDefault();
  }
  return <div className="tc-menu" ref={box} onKeyDown={move}>
    <button type="button" className="button small" aria-haspopup="true" aria-expanded={open} aria-label={name} disabled={disabled} onClick={() => setOpen(!open)}>{label}</button>
    {open && <div className="tc-menu-list" onClick={e => { if ((e.target as Element).closest('button, a')) setOpen(false); }}>{children}</div>}
  </div>;
}

/** What a manual change does, shown before it is applied. */
export function Impact({ desk, preview }: { desk: Desk; preview?: ArrangementPreview }) {
  if (!preview) return null;
  if (preview.error) return <ErrorNote text={preview.error} />;
  const { changes, warnings } = preview, prefix = `${desk.event.config.name} · `, short = (text: string) => text.replaceAll(prefix, '');
  const pair = (ids?: [string, string]) => ids?.map(id => desk.teamName(id)).join(' 对 ');
  return <div className="tc-impact" aria-live="polite">
    <strong>{changes.length ? `将改变 ${changes.length} 场比赛` : '没有比赛会改变'}</strong>
    {changes.length > 0 && <ul>{changes.slice(0, 8).map(c => <li key={c.matchId}><span>{short(c.title)}{c.kind === 'changed' && pair(c.before) !== pair(c.after) ? `，原为 ${pair(c.before)}` : ''}{c.moved && `，原定 ${dateText(c.moved[0])}`}</span>
      {c.kind === 'removed' ? <em>取消这一场</em> : <em>{c.kind === 'added' ? '新增 ' : ''}{c.moved && pair(c.before) === pair(c.after) ? '' : pair(c.after)}{c.moved && `${pair(c.before) === pair(c.after) ? '' : '，'}改到 ${dateText(c.moved[1])}`}</em>}</li>)}</ul>}
    {changes.length > 8 && <small>另有 {changes.length - 8} 场</small>}
    {warnings.length > 0 && <div className="tc-note" data-tone="warn"><div><b>需要留意</b>{warnings.slice(0, 6).map((w, i) => <p key={i}>{short(w.text)}</p>)}{warnings.length > 6 && <p>另有 {warnings.length - 6} 条</p>}</div></div>}
  </div>;
}

/** Every participant a match can be given, grouped the way people look for them. */
export function EntrySelect({ desk, match, value, label, onChange, disabled }: {
  desk: Desk; match?: Match; value: TournamentEntry | null; label: string; onChange: (value: TournamentEntry | null) => void; disabled?: boolean;
}) {
  const { event, matches, teamName } = desk;
  const teams = teamOptions(event), sources = matches.filter(m => m.id !== match?.id && ['knockout', 'upper', 'lower', 'final', 'extra'].includes(m.tournament!.stage) && m.tournament!.state !== 'bye');
  const options = new Map<string, TournamentEntry>();
  const option = (entry: TournamentEntry) => { const key = entryKey(entry); options.set(key, entry); return <option key={key} value={key}>{entryText(entry, desk)}</option>; };
  const body = <>
    <optgroup label="参赛队">{teams.map(id => option({ kind: 'team', teamId: id }))}</optgroup>
    {event.groups.length > 0 && <optgroup label="小组名次">{event.groups.flatMap(g => g.teamIds.map((_, i) => option({ kind: 'rank', group: g.id, rank: i + 1 })))}</optgroup>}
    {sources.length > 0 && <optgroup label="其他场次的胜者或败者">{sources.flatMap(m => [option({ kind: 'winner', matchId: m.id }), option({ kind: 'loser', matchId: m.id })])}</optgroup>}
    <optgroup label="其他">{option({ kind: 'bye' })}</optgroup>
  </>;
  const selected = value && value.kind !== 'swiss' ? entryKey(value) : '';
  return <label className="field"><span>{label}</span><select aria-label={label} value={selected} disabled={disabled} onChange={e => onChange(e.target.value ? options.get(e.target.value)! : null)}>
    <option value="">{match ? '自动' : '请选择'}</option>{body}
    {selected && !options.has(selected) && value?.kind === 'team' && <option value={selected}>{teamName(value.teamId)}</option>}
  </select></label>;
}

/** Teams that still hold a place, by seed. */
export function teamOptions(event: Tournament): string[] {
  const swaps = event.adjustments?.replacements ?? [], out = new Set(event.adjustments?.withdrawn?.map(w => w.teamId));
  const holder = (id: string) => swaps.reduce((now, r) => r.from === now ? r.to : now, id);
  return event.config.teamIds.map(holder).filter(id => !out.has(id));
}
