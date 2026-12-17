import { useMemo, useRef, useState } from 'react';
import { Archive, ArchiveRestore, CalendarDays, CalendarRange, Copy, Download, Pencil, Plus, Search } from 'lucide-react';
import type { BroadcastAction, Match, StateContext } from '../../shared/types';
import type { Standing } from '../../shared/tournament-types';
import { tournamentFormats, tournamentStates } from '../../shared/tournaments';
import { protectedMatchIds, roundName, scheduleOpen } from '../../shared/tournament-edit';
import { tournamentReport } from '../../shared/tournament-report';
import { programState } from '../../shared/production';
import { HoldButton } from '../components/ProductionDesk';
import { BusTag, CountTabs, scheduleBus } from './ManagementEditors';
import { BatchEditor, dateText, MatchEditor, opponent, RoundBoard, TournamentTeams } from './TournamentEditors';
import { TournamentSetup, type SetupMode } from './TournamentSetup';
import './tournament-workspace.css';
import './tournament-edit.css';

const sourceNames = { live: '终局原始数据', eog: '客户端结算', details: '比赛详情', timeline: '比赛时间线' } as const;
const eventStatus = { scheduled: '待开赛', live: '进行中', finished: '已完赛' } as const;
type View = 'schedule' | 'board' | 'teams' | 'standings' | 'players' | 'archive' | 'assets';

export function TournamentWorkspace(ctx: StateContext) {
  const { state, seat, connected, send, notify } = ctx;
  const [selected, setSelected] = useState(''), [setup, setSetup] = useState<SetupMode>(), [view, setView] = useState<View>('schedule');
  const [showStored, setShowStored] = useState(false), [search, setSearch] = useState('');
  const [day, setDay] = useState(''), [batch, setBatch] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [query, setQuery] = useState(''), [filter, setFilter] = useState('all'), [page, setPage] = useState(0), [editId, setEditId] = useState('');
  const active = useRef(false);
  const canEdit = !!seat && !!connected && ['director', 'data'].includes(seat.role);
  const canDirect = canEdit && seat?.role === 'director' && state.production?.control?.owner === seat.id;
  const events = state.tournaments ?? [];
  const listing = events.filter(t => !!t.archivedAt === showStored);
  const event = listing.find(t => t.id === selected) ?? listing.at(-1);
  const visible = listing.filter(t => t.config.name.toLowerCase().includes(search.trim().toLowerCase()));
  const data = useMemo(() => event ? tournamentReport(state, event) : undefined, [state, event]);
  const onAir = programState(state);
  const teamName = (id?: string) => state.teams.find(t => t.id === id)?.name ?? event?.teams.find(t => t.id === id)?.name ?? '待定';
  async function run(action: BroadcastAction, message: string, after?: () => void) {
    if (active.current) return;
    active.current = true; setBusy(true); setError('');
    try { await send(action); notify(message, 'success'); after?.(); }
    catch (e) { setError(e instanceof Error ? e.message : '操作失败，输入已保留'); }
    finally { active.current = false; setBusy(false); }
  }
  const locked = event ? protectedMatchIds(state,event) : new Set<string>();
  const matchDay = (m: Match) => new Date(m.scheduledAt).toLocaleDateString('zh-CN');
  const days = [...new Set(data?.matches.map(matchDay))];
  const rows = data?.matches.filter(m => {
    if (day && days.includes(day) && day !== matchDay(m)) return false;
    if (filter !== 'all' && m.tournament!.state !== filter) return false;
    if (!query.trim()) return true;
    const fields = [m.title, roundName(m), m.tournament!.venue, m.tournament!.note, teamName(m.blueTeamId), teamName(m.redTeamId),
      state.teams.find(t => t.id === m.blueTeamId)?.tag, state.teams.find(t => t.id === m.redTeamId)?.tag];
    return fields.join(' ').toLowerCase().includes(query.trim().toLowerCase());
  }) ?? [];
  const available = rows.filter(m => scheduleOpen(m, locked));
  const currentPage = Math.min(page, Math.max(0, Math.ceil(rows.length / 30) - 1));
  const top = () => viewport.current?.scrollTo({top: 0, left: 0});
  const resetFilters = () => { setQuery(''); setFilter('all'); setDay(''); setPage(0); top(); };
  const changeView = (id: View) => { setView(id); setEditId(''); setBatch(false); setError(''); top(); };
  const openEvent = (id: string) => { setSelected(id); setSetup(undefined); resetFilters(); changeView('schedule'); };
  const start = (mode: SetupMode) => { setSelected(event?.id ?? ''); setSetup(mode); setError(''); };
  function findMatch(match: Match) {
    resetFilters(); changeView('schedule');
    setPage(Math.floor((data?.matches.indexOf(match) ?? 0) / 30));
    setEditId(match.id);
    requestAnimationFrame(() => viewport.current?.querySelector('[data-open="true"]')?.scrollIntoView({block: 'nearest'}));
  }
  const stageLabel = (m: Match) => m.title.slice((event?.config.name.length ?? 0) + 3);
  const rounds: { label: string; rows: Match[] }[] = [];
  for (const m of rows.slice(currentPage * 30, (currentPage + 1) * 30)) {
    const label = roundName(m), last = rounds.at(-1);
    if (last?.label === label) last.rows.push(m); else rounds.push({ label, rows: [m] });
  }

  return <div className="tournament-workspace">
    <aside className="tournament-directory">
      <div className="tournament-directory-tools">
        <CountTabs items={[{ id: 'active', label: '赛事', count: events.filter(t => !t.archivedAt).length },
          { id: 'stored', label: '已收起', count: events.filter(t => t.archivedAt).length }]}
          value={showStored ? 'stored' : 'active'} label="赛事目录" onChange={id => { setShowStored(id === 'stored'); setSearch(''); openEvent(''); }} />
        <label className="domain-search"><Search size={15} /><input aria-label="搜索赛事" placeholder="按赛事名称查找" value={search} onChange={e => setSearch(e.target.value)} /></label>
      </div>
      <div className="domain-scroll tournament-event-list">
        {[...visible].reverse().map(t => <button key={t.id} className="manage-object" disabled={busy} aria-pressed={!setup && t.id === event?.id} onClick={() => openEvent(t.id)}>
          <span><strong>{t.config.name}</strong><small>{tournamentFormats[t.config.format]} · {t.config.teamIds.length} 队</small>
            <small>{eventStatus[t.status]} · {new Date(t.config.startAt).toLocaleDateString('zh-CN')}</small></span>
        </button>)}
        {!visible.length && <p className="tournament-list-empty">{search ? '没有匹配的赛事。' : showStored ? '还没有收起的赛事。' : '还没有整届赛事。'}</p>}
      </div>
      <p className="tournament-muted">收起仅整理赛事目录，赛程、逐局档案和导出内容都会保留。</p>
      <button className="button" disabled={!canEdit || busy} onClick={() => start('create')}><Plus size={16} />建立整届赛事</button>
    </aside>
    <div className="tournament-content domain-scroll">
      {error && <div role="alert" className="domain-note error">{error}</div>}
      {setup ? <TournamentSetup key={setup} mode={setup} state={state} event={event} busy={busy} canEdit={canEdit}
        run={run} close={() => { setSetup(undefined); setError(''); }}
        saved={id => { if (!id) setShowStored(false); setSearch(''); openEvent(id); }} /> : event && data ? <>
        <header className="tournament-header">
          <div>
            <h2>{event.config.name}</h2>
            <p><span className="gl-tag">{eventStatus[event.status]}</span><span>{tournamentFormats[event.config.format]} · {event.config.teamIds.length} 支队伍</span><span>已完成 {data.completed} / {data.actual} 场 · 已归档 {data.results.length} 局{event.championTeamId ? ` · 冠军：${teamName(event.championTeamId)}` : ''}</span></p>
            <progress aria-label="赛事进度" max={data.actual || 1} value={data.completed} />
          </div>
          <div className="domain-actions">
            <button className="button small" disabled={!canEdit || busy} onClick={() => start('edit')}><Pencil size={14} />编辑赛事</button>
            <button className="button small" disabled={!canEdit || busy} onClick={() => start('copy')}><Copy size={14} />复制新建</button>
            <button className="button small" disabled={!canDirect || busy} onClick={() => void run({
              type: 'archive-tournament', tournamentId: event.id, archived: !event.archivedAt,
            }, event.archivedAt ? '已恢复到赛事目录' : '赛事和档案保留在“已收起”中', () => openEvent(''))}>
              {event.archivedAt ? <><ArchiveRestore size={14} />恢复显示</> : <><Archive size={14} />收起赛事</>}</button>
            <a className="button small" href={`/api/tournaments/${event.id}/export?format=zip`}><Download size={15} />整届打包</a>
            <a className="button small" href={`/api/tournaments/${event.id}/export?format=csv`}>统计 CSV</a>
          </div>
        </header>
        {event.blockedReason && <div role="alert" className="domain-note error">{event.blockedReason}</div>}
        <div className="tournament-bar">
          <CountTabs items={[{ id: 'schedule', label: '对阵与晋级' }, { id: 'board', label: '轮次总览' }, { id: 'teams', label: '参赛名单' }, { id: 'standings', label: '积分排名' }, { id: 'players', label: '选手统计' }, { id: 'archive', label: '逐局档案', count: data.results.length }, { id: 'assets', label: '赛事素材', count: data.assets.length }]} value={view} onChange={changeView} label="赛事内容" />
          {view === 'schedule' && !batch && <div className="tournament-toolbar">
            <label className="domain-search"><Search size={15} /><input aria-label="搜索本届对阵" placeholder="搜索队伍、轮次、场地或备注" value={query} onChange={e => { setQuery(e.target.value); setPage(0); top(); }} /></label>
            {days.length > 1 && <select aria-label="筛选比赛日" value={days.includes(day) ? day : ''} onChange={e => { setDay(e.target.value); setPage(0); top(); }}>
              <option value="">全部比赛日</option>{days.map(date => <option key={date}>{date}</option>)}
            </select>}
            <select aria-label="筛选对阵状态" value={filter} onChange={e => { setFilter(e.target.value); setPage(0); top(); }}>{Object.entries({ all: '全部对阵', ...tournamentStates }).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
            <button className="button small" disabled={!canEdit || busy || !available.length} onClick={() => {setEditId(''); setBatch(true); top();}}><CalendarRange size={15} />批量排期</button>
          </div>}
        </div>
        <div key={event.id} ref={viewport} className="tournament-view domain-scroll" data-view={view}>
          {view === 'teams' && <TournamentTeams state={state} event={event} disabled={busy || !canEdit} onAction={run} />}
          {view === 'board' && <><p className="tournament-muted">按轮次查看队伍、比分与晋级来源。点选场次可前往对阵详情。</p>
            <RoundBoard matches={data.matches} state={state} teamName={teamName} open={findMatch} /></>}
          {view === 'schedule' && batch && <BatchEditor state={state} event={event} rows={available} teamName={teamName}
            disabled={busy || !canEdit} onAction={run} close={() => {setBatch(false); setError(''); top();}} />}
          {view === 'schedule' && !batch && <>
            <div className="tournament-match-list">
              {rounds.length > 0 && <div className="tournament-match-head" aria-hidden="true"><span>场次</span><span data-side="blue">蓝方</span><span /><span data-side="red">红方</span><span>状态</span><span /></div>}
              {rounds.map(round => <section className="tournament-round" key={round.rows[0].id} aria-label={round.label}>
                <h3>{round.label}<small>{round.rows.length} 场</small></h3>
                {round.rows.map(m => {
                  const blue = opponent(m,'blue',state,teamName), red = opponent(m,'red',state,teamName);
                  const winner = !m.tournament!.winnerTeamId ? undefined : m.tournament!.winnerTeamId === m.blueTeamId ? 'blue' : m.tournament!.winnerTeamId === m.redTeamId ? 'red' : undefined;
                  return <article key={m.id} className="tournament-match" data-match-id={m.id} data-state={m.tournament!.state} data-open={editId === m.id}>
                    <div className="tournament-match-info">
                      <div className="tournament-match-stage">
                        <small>第 {m.tournament!.order + 1} 场<span className="sr-only"> · {stageLabel(m)}</span><BusTag bus={scheduleBus(state, onAir, m.id)} /></small>
                        {m.tournament!.customLabel && <strong title={m.tournament!.customLabel}>{m.tournament!.customLabel}</strong>}
                        <small>{dateText(m.scheduledAt)} · {m.format}</small>
                        {m.tournament!.venue && <small title={m.tournament!.venue}>{m.tournament!.venue}</small>}
                      </div>
                      <div className="tournament-versus" data-winner={winner}><strong data-pending={!m.blueTeamId} title={blue}>{blue}</strong><b>{m.blueScore} : {m.redScore}</b><strong data-pending={!m.redTeamId} title={red}>{red}</strong></div>
                      <small className="tournament-match-state">{tournamentStates[m.tournament!.state]}{m.status === 'live' ? ' · 对局进行中' : ''}</small>
                      {m.tournament!.note && <p className="tournament-note">{m.tournament!.note}</p>}
                      {m.tournament!.pairingWarning && <p role="status">{m.tournament!.pairingWarning}</p>}
                    </div>
                    <div className="domain-actions"><button className="button small" aria-expanded={editId === m.id} disabled={!canEdit || busy} onClick={() => { setEditId(editId === m.id ? '' : m.id); setError(''); }}>调整 / 赛果</button><HoldButton disabled={!canDirect || busy || !!m.tournament!.manualResult || !['ready', 'complete'].includes(m.tournament!.state)} onExecute={() => void run({ type: 'load-match', matchId: m.id }, '对阵已载入准备区')}>按住载入</HoldButton></div>
                    {editId === m.id && <MatchEditor state={state} event={event} match={m} locked={locked} teamName={teamName}
                      disabled={busy || !canEdit} canDirect={canDirect} onAction={run} close={() => {setEditId(''); setError('');}} />}
                  </article>;
                })}
              </section>)}
            </div>
            {!rows.length && <div className="domain-empty">当前筛选下没有对阵。<button className="button small" onClick={resetFilters}>清除筛选</button></div>}
            {rows.length > 30 && <div className="domain-actions tournament-pages"><button className="button small" disabled={!currentPage} onClick={() => {setPage(currentPage - 1); top();}}>上一页</button><span>{currentPage + 1} / {Math.ceil(rows.length / 30)}</span><button className="button small" disabled={(currentPage + 1) * 30 >= rows.length} onClick={() => {setPage(currentPage + 1); top();}}>下一页</button></div>}
          </>}
          {view === 'standings' && <><p className="tournament-muted">胜 3 分，负 0 分。按积分{event.config.format === 'swiss' ? '、对手积分和' : ''}、净胜局、胜局排序；两队同分比较相互战绩，再按种子顺序。瑞士轮轮空计 3 分。淘汰赛名次以晋级和冠军为准。</p>{data.groups.length ? data.groups.map(g => <section key={g.id}><h3>{g.id} 组 · 前 {event.config.advancePerGroup} 名晋级</h3><Standings rows={g.standings} teamName={teamName} /></section>) : <Standings rows={data.standings} teamName={teamName} />}</>}
          {view === 'players' && <><p className="tournament-muted">根据有效单局归档累计。括号内为该指标已有数据的局数；缺失数据保留为空。</p><div className="tournament-table-scroll"><table><thead><tr>{['选手 / 战队', '局数', '胜局', '击杀 / 死亡 / 助攻', '场均补刀', '场均金币', '场均英雄伤害', '场均视野'].map((h, i) => <th key={h} className={i ? 'num' : undefined}>{h}</th>)}</tr></thead><tbody>{data.players.map(p => <tr key={p.id}><td>{p.name}<small>{teamName(p.teamId)}</small></td><td className="num">{p.games}</td><td className="num">{p.wins}</td><td className="num">{p.scoreGames ? `${p.kills} / ${p.deaths} / ${p.assists} (${p.scoreGames})` : '—'}</td>{([[p.cs, p.scoreGames], [p.gold, p.goldGames], [p.damage, p.damageGames], [p.vision, p.visionGames]] as const).map(([total, count], i) => <td key={i} className="num">{count ? `${Math.round(total / count)} (${count})` : '—'}</td>)}</tr>)}</tbody></table></div>{!data.players.length && <div className="domain-empty">完成第一局归档后，这里会汇总选手表现。</div>}</>}
          {view === 'archive' && <><p className="tournament-muted">结束信号触发逐局归档，并在后台补拉客户端数据。可在客户端保持连接时重试未取得的项目。</p>{data.results.map(r => <details key={r.id} className="tournament-archive"><summary><strong>{r.match.title} · 第 {r.game} 局</strong><span>{r.winnerTeamId ? `${teamName(r.winnerTeamId)} 获胜` : '胜方待确认'} · {r.terminalSampleComplete ? '核心终局统计齐全' : '终局统计含缺失'}</span></summary><p>对局 ID：{r.sourceGameId ?? '尚未取得'} · {r.snapshot.players.length} 名选手 · {r.snapshot.events.length} 个事件 · {r.snapshot.economy.length} 个经济采样点</p><div className="tournament-source-grid">{Object.entries(sourceNames).map(([key, label]) => { const source = r.archive?.sources[key as keyof typeof sourceNames]; return <div key={key} data-status={source?.status ?? 'pending'}><strong>{label}</strong><span>{source?.status === 'saved' ? '已保存' : source?.status === 'unavailable' ? '未取得 · 可重试' : key === 'live' ? '原始响应未取得 · 快照已保留' : !r.sourceGameId ? '等待对局 ID' : '等待采集'}</span>{source?.detail && <small>{source.detail}</small>}</div>; })}</div><div className="domain-actions"><a className="button small" href={`/api/game-archives/${r.id}`}>下载此局完整数据</a><button className="button small" disabled={!canEdit || busy || !r.sourceGameId} onClick={() => void run({ type: 'retry-game-archive', resultId: r.id }, '已加入后台补采队列')}>重试缺失数据</button></div><details><summary>查看十人快照、BP 与事件</summary><pre>{JSON.stringify({ players: r.snapshot.players, draft: r.draft, stats: r.snapshot.stats, events: r.snapshot.events }, null, 2)}</pre></details></details>)}{!data.results.length && <div className="domain-empty">载入对阵并完成比赛后，单局数据会自动归入本届赛事。人工补录大场比分会保留补录原因。</div>}{data.invalidAttempts.length > 0 && <details className="tournament-archive"><summary>作废与重赛记录 · {data.invalidAttempts.length}</summary>{data.invalidAttempts.map((a,i)=><p key={i}>{a.result?.match.title} · 第 {a.result?.game} 局 · {a.reason} {a.result&&<a className="button small" href={`/api/game-archives/${a.result.id}`}>下载作废局数据</a>}</p>)}</details>}{event.history.length > 0 && <details className="tournament-archive"><summary>大场赛果补录 / 修订记录 · {event.history.length}</summary>{event.history.map((h, i) => <p key={i}>{dateText(h.at)} · {h.label || data.matches.find(m => m.id === h.matchId)?.title} · {h.before?.join(':')} → {h.cleared ? '已撤销' : h.after.join(':')} · {h.reason}</p>)}</details>}</>}
          {view === 'assets' && <><p className="tournament-muted">参赛战队的队标与选手照片自动归集。勾选其他赛事图片后，整届打包会带上这些素材。</p><div className="tournament-assets">{state.assets.map(a => <label key={a.id} className="tournament-asset"><img src={a.url} alt={a.name} /><span><input type="checkbox" checked={data.assets.some(asset => asset.id === a.id)} disabled={!canEdit || busy || data.assets.some(asset => asset.id === a.id) && !event.assetIds.includes(a.id)} onChange={e => void run({ type: 'update-tournament', tournamentId: event.id, assetIds: e.target.checked ? [...event.assetIds, a.id] : event.assetIds.filter(id => id !== a.id) }, '赛事素材已更新')} />{a.name}</span><small>{event.assetIds.includes(a.id) ? '赛事关联素材' : data.assets.some(asset => asset.id === a.id) ? '战队 / 选手资料' : '可关联'}</small></label>)}</div>{!state.assets.length && <div className="domain-empty">在“图片素材”上传队标、选手照片或赛事图片后，即可在此关联。</div>}</>}
        </div>
      </> : <div className="domain-empty tournament-empty"><CalendarDays size={32} /><h2>{showStored ? '已收起的赛事会保留在这里' : '从整届赛事开始准备'}</h2><p>支持单败、双败、循环赛、小组赛接淘汰赛和瑞士轮。输入参赛队伍，一次生成赛程并持续归档。</p><button className="button primary" disabled={!canEdit} onClick={() => start('create')}>建立整届赛事</button></div>}
    </div>
  </div>;
}

function Standings({ rows, teamName }: { rows: Standing[]; teamName: (id: string) => string }) {
  return <div className="tournament-table-scroll"><table><thead><tr>{['排名', '战队', '场次', '胜 / 负', '局分', '积分', '对手积分和', '轮空'].map((h, i) => <th key={h} className={i > 1 ? 'num' : undefined}>{h}</th>)}</tr></thead><tbody>{rows.map(r => <tr key={r.teamId}><td className="rank">{r.rank}</td><td>{teamName(r.teamId)}</td><td className="num">{r.played}</td><td className="num">{r.wins} / {r.losses}</td><td className="num">{r.gameWins} : {r.gameLosses}</td><td className="num"><strong>{r.points}</strong></td><td className="num">{r.buchholz}</td><td className="num">{r.byes}</td></tr>)}</tbody></table></div>;
}
