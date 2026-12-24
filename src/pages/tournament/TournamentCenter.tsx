import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, CalendarRange, ChevronDown, Plus, Search } from 'lucide-react';
import type { BroadcastAction, StateContext } from '../../../shared/types';
import type { Tournament } from '../../../shared/tournament-types';
import { tournamentFormats } from '../../../shared/tournaments';
import { protectedMatchIds, scheduleOpen } from '../../../shared/tournament-edit';
import { tournamentReport } from '../../../shared/tournament-report';
import { CountTabs } from '../ManagementEditors';
import { ErrorNote, Menu, type Desk } from './common';
import { FocusStrip, ScheduleView, statusFilters, type StatusFilter } from './ScheduleView';
import { BracketView } from './BracketView';
import { AddMatch, TeamsView } from './TeamsView';
import { DataView } from './DataView';
import { MatchPanel } from './MatchPanel';
import { ReflowDialog } from './ReflowDialog';
import { SetupWizard, type SetupMode } from './SetupWizard';
import './tournament.css';

const eventStatus = { scheduled: '待开赛', live: '进行中', finished: '已完赛' } as const;
type View = 'schedule' | 'draw' | 'teams' | 'data';
const views = [{ id: 'schedule', label: '赛程' }, { id: 'draw', label: '对阵图' }, { id: 'teams', label: '队伍' }, { id: 'data', label: '数据与归档' }] as const;

export function TournamentCenter({ state, seat, connected, send, notify }: StateContext) {
  const [chosen, setChosen] = useState(''), [view, setView] = useState<View>('schedule'), [matchId, setMatchId] = useState<string>(), [reveal, setReveal] = useState(0);
  const [setup, setSetup] = useState<SetupMode>(), [reflowing, setReflowing] = useState(false), [adding, setAdding] = useState(false), [query, setQuery] = useState(''), [filter, setFilter] = useState<StatusFilter>('all');
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>(), active = useRef(false), drafts = useRef(new Map<string, unknown>()), [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60000); return () => clearInterval(timer); }, []);
  const events = state.tournaments ?? [], listed = events.filter(t => !t.archivedAt);
  const event = events.find(t => t.id === chosen) ?? listed.filter(t => t.status === 'live').at(-1) ?? listed.at(-1);
  // Once shown, an event stays open even when another one starts.
  useEffect(() => { if (event && chosen !== event.id) setChosen(event.id); }, [event?.id]);
  const canEdit = !!seat && !!connected && ['director', 'data'].includes(seat.role), canDirect = canEdit && seat?.role === 'director' && state.production?.control?.owner === seat.id;
  const data = useMemo(() => event ? tournamentReport(state, event) : undefined, [state, event]);
  const locked = useMemo(() => event ? protectedMatchIds(state, event) : new Set<string>(), [state, event]);
  const run = useCallback(async (action: BroadcastAction, message: string) => {
    if (active.current) return '上一项操作还在保存，请稍候。';
    active.current = true; setBusy(true);
    try { await send(action); notify(message, 'success'); return undefined; }
    catch (e) { return e instanceof Error ? e.message : '操作失败，输入已保留。'; }
    finally { active.current = false; setBusy(false); }
  }, [send, notify]);
  const teamName = (id?: string) => state.teams.find(t => t.id === id)?.name ?? event?.teams.find(t => t.id === id)?.name ?? '待定';
  const open = useCallback((id: string) => { setMatchId(id); setReveal(n => n + 1); }, []);
  const show = (id: string) => { setChosen(id); setSetup(undefined); setMatchId(undefined); setQuery(''); setFilter('all'); setView('schedule'); setError(undefined); };
  // A new event arrives with the next state update; open it as soon as it is there.
  const before = useRef<Set<string>>(undefined);
  useEffect(() => { const added = before.current && events.find(t => !before.current!.has(t.id)); if (added) { before.current = undefined; show(added.id); } });
  const start = (mode: SetupMode) => { if (event) setChosen(event.id); setSetup(mode); setError(undefined); };

  if (setup) return <div className="tc"><SetupWizard key={setup} mode={setup} state={state} event={event} now={now} canEdit={canEdit} busy={busy}
    run={async (action, message) => { if (action.type === 'create-tournament') before.current = new Set(events.map(t => t.id)); const failed = await run(action, message); if (failed) before.current = undefined; return failed; }}
    close={() => setSetup(undefined)} saved={id => { if (id) show(id); }} /></div>;
  if (!event || !data) return <div className="tc"><div className="domain-empty tc-empty"><CalendarDays size={32} />{events.length > 0 ? <><h2>当前没有显示中的赛事</h2><p>已收起的赛事和归档都保留着。</p></> : <><h2>还没有赛事</h2><p>选好队伍和赛制，赛程、晋级和积分会自动生成。</p></>}
    <button type="button" className="button primary" disabled={!canEdit} onClick={() => start('create')}>新建赛事</button>{events.length > 0 && <EventSwitcher events={events} show={show} label="查看已收起的赛事" />}</div></div>;

  const matches = data.matches, match = matches.find(m => m.id === matchId), desk: Desk = { state, event, matches, locked, now, canEdit, canDirect, busy, run, teamName, open, drafts: drafts.current };
  const blocking = event.blockedReason && matches.find(m => event.blockedReason!.includes(`「${m.title}」`));
  const openCount = matches.filter(m => scheduleOpen(m, locked)).length, withPanel = view === 'schedule' || view === 'draw';
  return <div className="tc">
    <header className="tc-head">
      <h2><EventSwitcher events={events} event={event} show={show} /></h2>
      <p><span className="gl-tag" data-tone={event.status === 'live' ? 'ok' : undefined}>{eventStatus[event.status]}</span>{event.archivedAt && <span className="gl-tag">已收起</span>}<span>{tournamentFormats[event.config.format]}</span><span>{event.config.teamIds.length} 队</span><span>已完赛 {data.completed}/{data.actual}</span></p>
      <div className="tc-actions">
        <button type="button" className="button small" disabled={!canEdit || busy} onClick={() => start('edit')}>编辑赛事</button>
        <Menu label={<>更多<ChevronDown size={14} /></>} name="更多赛事操作">
          <button type="button" disabled={!canEdit || busy} onClick={() => start('copy')}>复制新建</button>
          <a href={`/api/tournaments/${event.id}/export?format=zip`}>导出整届资料（ZIP）</a>
          <a href={`/api/tournaments/${event.id}/export?format=csv`}>导出统计表（CSV）</a><hr />
          <button type="button" disabled={!canDirect || busy} onClick={() => void run({ type: 'archive-tournament', tournamentId: event.id, archived: !event.archivedAt }, event.archivedAt ? '已恢复显示' : '赛事已收起，资料都会保留').then(failed => { setError(failed); if (!failed && !event.archivedAt) setChosen(''); })}>{event.archivedAt ? '恢复显示' : '收起赛事'}</button>
        </Menu>
        <button type="button" className="button small" disabled={!canEdit || busy} onClick={() => start('create')}><Plus size={14} />新建赛事</button>
      </div>
    </header>
    <div className="tc-bar">
      <CountTabs items={views} value={view} onChange={id => { setView(id); setError(undefined); }} label="赛事内容" />
      {view === 'schedule' && <div className="tc-tools">
        <label className="domain-search"><Search size={15} /><input type="search" aria-label="搜索场次" placeholder="搜索队伍、轮次或直播台" value={query} onChange={e => setQuery(e.target.value)} /></label>
        <select aria-label="筛选状态" value={filter} onChange={e => setFilter(e.target.value as StatusFilter)}>{Object.entries(statusFilters).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        <button type="button" className="button small" disabled={!canEdit || busy || !openCount} onClick={() => setReflowing(true)}><CalendarRange size={14} />重排未赛场次</button>
        <button type="button" className="button small" disabled={!canEdit || busy} onClick={() => setAdding(true)}><Plus size={14} />加一场</button>
      </div>}
    </div>
    {(error || event.blockedReason || connected === false) && <div className="tc-alerts">
      {connected === false && <p className="tc-note" data-tone="warn" role="alert">同步已中断。输入会保留，恢复连接后可以继续保存。</p>}
      <ErrorNote text={error} />
      {event.blockedReason && <div className="tc-note" data-tone="error" role="alert"><span>{event.blockedReason}</span>{blocking && <button type="button" className="button small" onClick={() => { setView('schedule'); open(blocking.id); }}>查看这一场</button>}</div>}
    </div>}
    <div className="tc-body" data-panel={withPanel && !!match || undefined}>
      <div className="tc-main">
        {withPanel && <FocusStrip desk={desk} selected={match?.id} />}
        {view === 'schedule' && <ScheduleView key={event.id} desk={desk} selected={match?.id} query={query} filter={filter} clearFilter={() => { setQuery(''); setFilter('all'); }} reveal={reveal} />}
        {view === 'draw' && <BracketView desk={desk} selected={match?.id} />}
        {view === 'teams' && <TeamsView key={event.id} desk={desk} />}
        {view === 'data' && <DataView key={event.id} desk={desk} data={data} />}
      </div>
      {withPanel && (match ? <MatchPanel desk={desk} match={match} close={() => setMatchId(undefined)} /> : <aside className="tc-panel tc-panel-empty"><p>选择一场比赛，在这里记录赛果或调整安排。</p></aside>)}
    </div>
    {reflowing && <ReflowDialog desk={desk} close={() => setReflowing(false)} />}
    {adding && <AddMatch desk={desk} close={() => setAdding(false)} />}
  </div>;
}

function EventSwitcher({ events, event, show, label }: { events: Tournament[]; event?: Tournament; show: (id: string) => void; label?: string }) {
  const [search, setSearch] = useState(''), text = search.trim().toLowerCase();
  const found = [...events].reverse().filter(t => t.config.name.toLowerCase().includes(text)), group = (rows: Tournament[], title: string) => rows.length > 0 && <section aria-label={title}><h3>{title}</h3>{rows.map(t =>
    <button type="button" key={t.id} aria-current={t.id === event?.id || undefined} onClick={() => { setSearch(''); show(t.id); }}><strong>{t.config.name}</strong><small>{eventStatus[t.status]} · {tournamentFormats[t.config.format]} · {t.config.teamIds.length} 队 · {new Date(t.config.startAt).toLocaleDateString('zh-CN')}</small></button>)}</section>;
  return <div className="tc-switcher"><Menu name={event ? `切换赛事，当前是${event.config.name}` : undefined} label={<><span>{event?.config.name ?? label}</span><ChevronDown size={16} /></>}>
    {events.length > 6 && <input type="search" aria-label="搜索赛事" placeholder="搜索赛事" value={search} onChange={e => setSearch(e.target.value)} />}
    {group(found.filter(t => !t.archivedAt), '当前赛事')}{group(found.filter(t => t.archivedAt), '已收起')}
    {!found.length && <p className="tc-hint">没有匹配的赛事。</p>}
  </Menu></div>;
}
