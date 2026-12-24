import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { Match } from '../../../shared/types';
import type { BestOf, TournamentBatch } from '../../../shared/tournament-types';
import { scheduleOpen, tournamentBestOf } from '../../../shared/tournament-edit';
import { manuallyArranged } from '../../../shared/tournament-arrange';
import { matchDays, openingDay, takesPlace, tournamentFocus, type MatchDay } from '../../../shared/tournament-focus';
import { programState } from '../../../shared/production';
import { BusTag, scheduleBus } from '../ManagementEditors';
import { dayText, ErrorNote, hasScore, matchNumber, matchPhase, PhaseText, roundText, sideText, StaleNote, timeText, winnerSide, type Desk } from './common';

export type StatusFilter = 'all' | 'open' | 'ready' | 'waiting' | 'done' | 'none';
export const statusFilters: Record<StatusFilter, string> = { all: '全部场次', open: '未完赛', ready: '可开赛与进行中', waiting: '等待前序', done: '已完赛', none: '轮空与无需进行' };

export function FocusStrip({ desk, selected }: { desk: Desk; selected?: string }) {
  const { state, event, matches, teamName, open } = desk, { current, next } = useMemo(() => tournamentFocus(state, matches), [state, matches]);
  if (event.status === 'finished' && event.championTeamId) return <div className="tc-focus" data-finished><span>冠军</span><strong>{teamName(event.championTeamId)}</strong></div>;
  if (event.status === 'finished') return <div className="tc-focus" data-finished><span>没有产生冠军</span><span>最后一场的双方都已缺席。</span></div>;
  if (!current.length && !next.length) return null;
  const card = (m: Match) => <button type="button" key={m.id} aria-pressed={selected === m.id} onClick={() => open(m.id)}>
    <small>{m.status === 'live' || current.includes(m) ? <PhaseText state={state} match={m} /> : <>{dayPrefix(m, desk.now)}{timeText(m.scheduledAt)}</>}{m.tournament!.venue && <span>{m.tournament!.venue}</span>}<BusTag bus={scheduleBus(state, programState(state), m.id)} /></small>
    <span className="tc-focus-teams"><strong title={sideText(m, 'blue', desk)}>{sideText(m, 'blue', desk)}</strong><b>{hasScore(m) ? `${m.blueScore}:${m.redScore}` : '对'}</b><strong title={sideText(m, 'red', desk)}>{sideText(m, 'red', desk)}</strong></span>
  </button>;
  return <div className="tc-focus">
    {current.length > 0 && <section aria-label="现在"><h3>现在</h3><div>{current.map(card)}</div></section>}
    {next.length > 0 && <section aria-label="接下来"><h3>接下来</h3><div>{next.map(card)}</div></section>}
  </div>;
}
const dayPrefix = (m: Match, now: number) => new Date(m.scheduledAt).toDateString() === new Date(now).toDateString() ? '' : `${new Date(m.scheduledAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })} `;

export function ScheduleView({ desk, selected, query, filter, clearFilter, reveal }: {
  desk: Desk; selected?: string; query: string; filter: StatusFilter; clearFilter: () => void; /** Changes when a match is opened from elsewhere. */ reveal: number;
}) {
  const { state, event, matches, locked, canEdit, open } = desk, list = useRef<HTMLDivElement>(null);
  const [toggled, setToggled] = useState<Record<string, boolean>>({}), [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const text = query.trim().toLowerCase(), filtering = !!text || filter !== 'all';
  const rows = useMemo(() => matches.filter(m => {
    const { phase } = matchPhase(state, m);
    // Byes stay out of the daily list. The filter and the search still reach them, so they can be arranged.
    if (filter === 'all' && !text && phase === 'none') return false;
    if (filter === 'open' ? phase === 'done' || phase === 'none' : filter === 'ready' ? phase !== 'ready' && phase !== 'live' : filter !== 'all' && phase !== filter) return false;
    if (!text) return true;
    const tags = [m.blueTeamId, m.redTeamId].map(id => state.teams.find(t => t.id === id)?.tag);
    return [m.title, roundText(m), matchNumber(m), m.tournament!.venue, m.tournament!.note, sideText(m, 'blue', desk), sideText(m, 'red', desk), ...tags].join(' ').toLowerCase().includes(text);
  }), [matches, state, filter, text]);
  const days = useMemo(() => matchDays(event, rows, true), [event, rows]);
  const opening = useMemo(() => openingDay(event, matchDays(event, matches), desk.now), [event.id]);
  const selectable = (m: Match) => canEdit && scheduleOpen(m, locked);
  const choose = (ids: string[], on: boolean) => setChosen(old => { const next = new Set(old); for (const id of ids) if (on) next.add(id); else next.delete(id); return next; });
  // Large round robins hold thousands of matches: only the days in view are expanded at first.
  const expanded = (day: MatchDay) => toggled[day.key] ?? (filtering ? rows.length <= 400 : !day.finished && (rows.length <= 400 || day.key === opening));
  // Only what is visible can be changed in bulk: a new search or a folded day never leaves hidden matches selected.
  const picked = days.filter(expanded).flatMap(d => d.matches).filter(m => chosen.has(m.id) && selectable(m));

  useLayoutEffect(() => { const day = opening && list.current?.querySelector<HTMLElement>(`[data-day="${opening}"]`); if (day && list.current) list.current.scrollTop = day.offsetTop; }, [event.id, opening]);
  useEffect(() => {
    if (!reveal || !selected) return;
    const day = days.find(d => d.matches.some(m => m.id === selected));
    if (day) setToggled(t => ({ ...t, [day.key]: true }));
    const frame = requestAnimationFrame(() => list.current?.querySelector(`[data-match-id="${selected}"]`)?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [reveal]);

  return <>
    <div className="tc-list domain-scroll" ref={list} data-picking={picked.length > 0 || undefined}>
      {days.map(day => {
        const isOpen = expanded(day), available = isOpen ? day.matches.filter(selectable) : [];
        return <section key={day.key} data-day={day.key} className="tc-day">
          <header>
            {available.length > 0 && <input type="checkbox" aria-label={`选中 ${dayText(day.key)} 的未赛场次`} checked={available.every(m => chosen.has(m.id))} onChange={e => choose(available.map(m => m.id), e.target.checked)} />}
            <button type="button" aria-expanded={isOpen} onClick={() => { setToggled(t => ({ ...t, [day.key]: !isOpen })); if (isOpen) choose(day.matches.map(m => m.id), false); }}><ChevronRight size={14} /><strong>{day.key === todayKey(desk.now) ? '今天 · ' : ''}{dayText(day.key)}</strong><span>{filter === 'none' ? `${day.matches.length} 场` : day.finished ? `${day.matches.length} 场已完赛` : `剩 ${day.open} 场，共 ${day.matches.length} 场`}</span></button>
          </header>
          {isOpen && <div className="tc-rows">{day.matches.map(m => <Row key={m.id} desk={desk} match={m} selected={selected === m.id} open={open} chosen={chosen.has(m.id)} choose={selectable(m) ? choose : undefined} />)}</div>}
        </section>;
      })}
      {!rows.length && <div className="domain-empty">没有符合条件的场次。{filtering && <button type="button" className="button small" onClick={clearFilter}>清除筛选</button>}</div>}
    </div>
    {picked.length > 0 && <BatchBar desk={desk} rows={picked} done={() => setChosen(new Set())} />}
  </>;
}
const todayKey = (now: number) => { const d = new Date(now); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

const Row = memo(function Row({ desk, match: m, selected, chosen, open, choose }: { desk: Desk; match: Match; selected: boolean; chosen: boolean; open: (id: string) => void; choose?: (ids: string[], on: boolean) => void }) {
  const meta = m.tournament!, blue = sideText(m, 'blue', desk), red = sideText(m, 'red', desk);
  return <div className="tc-row" data-match-id={m.id} data-state={meta.state} data-selected={selected || undefined}>
    <span className="tc-row-pick">{choose && <input type="checkbox" checked={chosen} aria-label={`选择${matchNumber(m)}`} onChange={e => choose([m.id], e.target.checked)} />}</span>
    <button type="button" aria-pressed={selected} onClick={() => open(m.id)}>
      <span className="tc-row-when">{takesPlace(m) && <><b>{timeText(m.scheduledAt)}</b><small title={meta.venue}>{meta.venue}</small></>}</span>
      <span className="tc-row-teams" data-winner={winnerSide(m)}><strong data-pending={!m.blueTeamId || undefined} title={blue}>{blue}</strong><b>{hasScore(m) ? `${m.blueScore}:${m.redScore}` : '对'}</b><strong data-pending={!m.redTeamId || undefined} title={red}>{red}</strong></span>
      <span className="tc-row-round"><span title={meta.customLabel ?? roundText(m)}>{meta.customLabel ?? roundText(m)}</span><small>{matchNumber(m)} · {m.format}</small></span>
      <span className="tc-row-state"><BusTag bus={scheduleBus(desk.state, programState(desk.state), m.id)} /><PhaseText state={desk.state} match={m} />{manuallyArranged(m) && <span className="gl-tag">人工</span>}</span>
    </button>
  </div>;
});

function BatchBar({ desk, rows, done }: { desk: Desk; rows: Match[]; done: () => void }) {
  const [tool, setTool] = useState<'shift' | 'venue' | 'format'>(), [amount, setAmount] = useState('30'), [direction, setDirection] = useState<1 | -1>(1), [venue, setVenue] = useState(''), [format, setFormat] = useState<BestOf>('BO3'), [error, setError] = useState<string>();
  const base = useRef(new Map<string, string>()), print = (m: Match) => JSON.stringify([m.scheduledAt, m.format, m.tournament!.venue]);
  // Remember what each match looked like when the tool was opened or the match was added.
  if (!tool) base.current.clear();
  else for (const m of rows) if (!base.current.has(m.id)) base.current.set(m.id, print(m));
  const stale = rows.some(m => (base.current.get(m.id) ?? print(m)) !== print(m));
  const number = Number(amount), valid = tool !== 'shift' || Number.isInteger(number) && number > 0 && number <= 525600;
  // Closing a tool also clears what was typed, so nothing old is applied to newer matches later.
  const close = () => { setTool(undefined); setAmount('30'); setDirection(1); setVenue(''); setFormat('BO3'); };
  async function apply(batch: Omit<TournamentBatch, 'matchIds'>) {
    const failed = await desk.run({ type: 'update-tournament', tournamentId: desk.event.id, expectedConfigVersion: desk.state.production?.configVersion, batch: { matchIds: rows.map(m => m.id), ...batch } }, `已更新 ${rows.length} 场比赛`);
    setError(failed); if (!failed) { setTool(undefined); done(); }
  }
  return <div className="tc-batch" role="region" aria-label="批量调整">
    <strong>已选 {rows.length} 场</strong>
    {(['shift', 'venue', 'format'] as const).map(id => <button type="button" key={id} className="button small" aria-pressed={tool === id} onClick={() => { if (tool === id) close(); else setTool(id); setError(undefined); }}>{{ shift: '平移时间', venue: '改直播台', format: '改局数' }[id]}</button>)}
    <button type="button" className="button small ghost" onClick={done}>取消选择</button>
    {stale && <StaleNote reload={() => { close(); setError(undefined); }} />}
    {tool && <form onSubmit={e => { e.preventDefault(); if (valid && !stale) void apply(tool === 'shift' ? { shiftMinutes: number * direction } : tool === 'venue' ? { venue } : { format }); }}>
      {tool === 'shift' && <><select aria-label="平移方向" value={direction} onChange={e => setDirection(Number(e.target.value) as 1 | -1)}><option value={1}>推迟</option><option value={-1}>提前</option></select>
        <input type="number" aria-label="分钟数" min={1} max={525600} value={amount} onChange={e => setAmount(e.target.value)} /><span>分钟</span>
        {[15, 30, 60].map(n => <button type="button" key={n} className="button small ghost" onClick={() => setAmount(String(n))}>{n}</button>)}</>}
      {tool === 'venue' && <input aria-label="直播台" list="tc-venues-batch" maxLength={80} value={venue} placeholder="留空清除直播台" onChange={e => setVenue(e.target.value)} />}
      {tool === 'venue' && <datalist id="tc-venues-batch">{(desk.event.config.schedule?.venues ?? []).map(v => <option key={v} value={v} />)}</datalist>}
      {tool === 'format' && <select aria-label="局数" value={format} onChange={e => setFormat(e.target.value as BestOf)}>{tournamentBestOf.map(f => <option key={f}>{f}</option>)}</select>}
      <button className="button small primary" disabled={!valid || stale || desk.busy}>应用到 {rows.length} 场</button>
    </form>}
    <ErrorNote text={error} />
  </div>;
}
