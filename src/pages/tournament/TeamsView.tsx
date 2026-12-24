import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { Team } from '../../../shared/types';
import type { AdjustCommand, BestOf, TournamentEntry } from '../../../shared/tournament-types';
import { tournamentBestOf } from '../../../shared/tournament-edit';
import { currentTeamIds, previewArrangement } from '../../../shared/tournament-arrange';
import { tournamentStandings } from '../../../shared/tournaments';
import { managementId, TeamForm } from '../ManagementEditors';
import { Dialog, EntrySelect, ErrorNote, Impact, localDate, Menu, StaleNote, useBaseVersion, useDraft, type Desk } from './common';
import { GroupBoard, type Groups } from './GroupBoard';

type Task = { op: 'replace-team' | 'withdraw-team' | 'reinstate-team' | 'points' | 'rank'; teamId: string };

export function TeamsView({ desk }: { desk: Desk }) {
  const { event, state, teamName, canEdit, canDirect, busy } = desk, ids = useMemo(() => currentTeamIds(event), [event]);
  const [picked, setPicked] = useState<string>(), [grouping, setGrouping] = useState(false), [task, setTask] = useState<Task>();
  const teamId = picked && ids.includes(picked) ? picked : ids[0], out = new Set(event.adjustments?.withdrawn?.map(w => w.teamId));
  const scored = ['round-robin', 'swiss', 'groups-knockout'].includes(event.config.format), points = event.adjustments?.points ?? [], ranks = event.adjustments?.ranks ?? [];
  const row = (id: string, index: number) => { const team = state.teams.find(t => t.id === id), extra = points.filter(p => p.teamId === id).reduce((sum, p) => sum + p.points, 0); return <li key={id} data-selected={id === teamId || undefined}>
    <button type="button" aria-pressed={id === teamId} onClick={() => setPicked(id)}><i>{index + 1}</i><span title={teamName(id)}>{teamName(id)}</span>{desk.drafts.has(`team:${id}`) && id !== teamId && <small className="gl-tag">未保存</small>}{out.has(id) ? <small className="gl-tag">已退赛</small> : extra ? <small>{extra > 0 ? '+' : ''}{extra} 分</small> : <small>{team?.players.length ?? 0} 人</small>}</button>
    <Menu label="更多" name={`${teamName(id)}的更多操作`} disabled={!canDirect || busy}>
      {!out.has(id) && <button type="button" onClick={() => setTask({ op: 'replace-team', teamId: id })}>换队</button>}
      <button type="button" onClick={() => setTask({ op: out.has(id) ? 'reinstate-team' : 'withdraw-team', teamId: id })}>{out.has(id) ? '恢复参赛' : '退赛'}</button>
      {scored && <><button type="button" onClick={() => setTask({ op: 'points', teamId: id })}>加减分</button><button type="button" onClick={() => setTask({ op: 'rank', teamId: id })}>同分时排在前面</button></>}
    </Menu></li>; };
  if (grouping) return <GroupEditor desk={desk} close={() => setGrouping(false)} />;
  return <div className="tc-teams">
    <div className="tc-teams-list">
      {event.groups.length > 0 && <div className="tc-actions"><button type="button" className="button small" disabled={!canEdit || busy} onClick={() => setGrouping(true)}>调整分组</button></div>}
      <div className="domain-scroll">{!canDirect && <p className="tc-hint">换队、退赛、加减分和同分排序由当前主导播操作。</p>}
        {event.groups.length ? event.groups.map(g => <section key={g.id}><h3>{g.id} 组</h3><ol>{ids.filter(id => inGroup(desk, g.teamIds).includes(id)).map(row)}</ol></section>) : <ol>{ids.map(row)}</ol>}
        {(points.length > 0 || ranks.length > 0) && <section className="tc-adjustments"><h3>生效中的调整</h3><ul>
          {points.map(p => <li key={p.id}><span>{teamName(p.teamId)} {p.points > 0 ? '+' : ''}{p.points} 分<small>{p.reason}</small></span><button type="button" className="text-button" disabled={!canDirect || busy} onClick={() => void desk.run({ type: 'adjust-tournament', tournamentId: event.id, command: { op: 'remove-points', id: p.id } }, '已取消这项加减分')}>取消</button></li>)}
          {ranks.map(r => <li key={r.id}><span>同分时 {r.teamIds.map(teamName).join(' 先于 ')}<small>{r.reason}</small></span><button type="button" className="text-button" disabled={!canDirect || busy} onClick={() => void desk.run({ type: 'adjust-tournament', tournamentId: event.id, command: { op: 'clear-rank', id: r.id } }, '已取消指定名次')}>取消</button></li>)}
        </ul></section>}
      </div>
    </div>
    {teamId && <TeamEditor key={teamId} desk={desk} teamId={teamId} />}
    {task && <AdjustDialog key={`${task.op}:${task.teamId}`} desk={desk} task={task} close={() => setTask(undefined)} />}
  </div>;
}
/** Groups keep the original seeds; the list shows whoever holds those places now. */
function inGroup(desk: Desk, seeds: string[]) { const swaps = desk.event.adjustments?.replacements ?? []; return seeds.map(id => swaps.reduce((now, r) => r.from === now ? r.to : now, id)); }

function TeamEditor({ desk, teamId }: { desk: Desk; teamId: string }) {
  const { state, run, canEdit, busy } = desk, team = state.teams.find(t => t.id === teamId), [kept, setKept, stale] = useDraft<Team>(desk, `team:${teamId}`, team), [error, setError] = useState<string>();
  if (!team) return <div className="domain-empty">战队库里没有这支队伍。</div>;
  const value = kept.id ? kept as Team : team, version = state.production?.configVersion, discard = () => { setKept({}); setError(undefined); };
  async function save() {
    const next = { ...value, name: value.name.trim(), tag: value.tag.trim().toUpperCase(), players: value.players.map(p => ({ ...p, name: p.name.trim(), account: p.account?.trim(), id: p.id ?? managementId() })) };
    if (!next.name || !next.tag) return setError('请填写战队名称和缩写。');
    if (next.players.some(p => !p.name)) return setError('请填写选手播出名称，或移除空白行。');
    const failed = await run({ type: 'set-teams', teams: state.teams.map(t => t.id === next.id ? next : t), expectedConfigVersion: version }, '战队资料已保存，待播名单已同步');
    if (failed) setError(failed); else discard();
  }
  return <section className="tc-team-editor">{stale && <StaleNote reload={discard} />}<ErrorNote text={error} />
    <TeamForm value={value} state={state} disabled={!canEdit || busy || stale} onSave={() => void save()} onDiscard={discard} onChange={next => { setError(undefined); setKept(JSON.stringify(next) === JSON.stringify(team) ? {} : next); }} /></section>;
}

function GroupEditor({ desk, close }: { desk: Desk; close: () => void }) {
  const { state, event, matches, locked, run, busy, canEdit } = desk, [groups, setGroups] = useState<Groups>(() => structuredClone(event.groups)), [reason, setReason] = useState(''), [error, setError] = useState<string>();
  const dirty = JSON.stringify(groups) !== JSON.stringify(event.groups), { version, stale } = useBaseVersion(state.production?.configVersion, dirty);
  const swaps = event.adjustments?.replacements ?? [], name = (id?: string) => desk.teamName(id && swaps.reduce((now, r) => r.from === now ? r.to : now, id));
  const played = new Set(matches.filter(m => m.tournament!.group && m.tournament!.stage === 'group' && locked.has(m.id)).flatMap(m => [m.tournament!.blue, m.tournament!.red]).flatMap(e => e.kind === 'team' ? [e.teamId] : []));
  const action = { type: 'arrange-tournament' as const, tournamentId: event.id, command: { op: 'groups' as const, groups, ...(reason.trim() ? { reason } : {}) } };
  const preview = useMemo(() => dirty ? previewArrangement(state, action) : undefined, [groups, state]);
  async function apply() { const failed = await run({ ...action, expectedConfigVersion: version }, '分组已更新'); if (failed) setError(failed); else close(); }
  return <div className="tc-group-editor domain-scroll">
    {stale && <StaleNote reload={() => setGroups(structuredClone(event.groups))} />}
    <p className="tc-hint">拖动队伍换组，拖到另一支队伍上可以互换。已在本组开赛或已有赛果的队伍不能换组，人工记录的赛果撤销后可以调整。</p>
    <fieldset disabled={busy || !canEdit || stale}><GroupBoard groups={groups} teamName={name} fixed={played} onChange={value => { setGroups(value); setError(undefined); }} />
      {dirty && <label className="field"><span>原因（选填）</span><input maxLength={300} value={reason} onChange={e => setReason(e.target.value)} /></label>}</fieldset>
    <Impact desk={desk} preview={preview} /><ErrorNote text={error} />
    <div className="tc-actions"><button type="button" className="button primary" disabled={!dirty || !!preview?.error || busy || stale} onClick={() => void apply()}>应用分组</button><button type="button" className="button" onClick={close}>{dirty ? '放弃调整' : '返回队伍'}</button></div>
  </div>;
}

function AdjustDialog({ desk, task, close }: { desk: Desk; task: Task; close: () => void }) {
  const { state, event, matches, teamName, run, busy } = desk, name = teamName(task.teamId), [reason, setReason] = useState(''), [target, setTarget] = useState(''), [points, setPoints] = useState(''), [order, setOrder] = useState<string[]>(), [error, setError] = useState<string>();
  const { version, stale } = useBaseVersion(state.production?.configVersion, true), seeds = event.groups.find(g => inGroup(desk, g.teamIds).includes(task.teamId));
  const scored = event.groups.length > 0 || ['round-robin', 'swiss'].includes(event.config.format);
  const table = task.op === 'rank' ? tournamentStandings(event, matches, seeds?.id) : [], own = table.find(r => r.teamId === task.teamId), level = table.filter(r => r.teamId !== task.teamId && r.points === own?.points);
  const tied = [task.teamId, ...level.map(r => r.teamId)], ranked = order?.length === tied.length && tied.every(id => order.includes(id)) ? order : tied;
  const swap = (i: number) => setOrder(ranked.map((id, at) => at === i ? ranked[i + 1] : at === i + 1 ? ranked[i] : id));
  const used = new Set([...event.config.teamIds, ...(event.adjustments?.replacements ?? []).map(r => r.to)]);
  const command: AdjustCommand | undefined = task.op === 'replace-team' ? target ? { op: task.op, teamId: task.teamId, withTeamId: target, reason } : undefined
    : task.op === 'points' ? Number.isInteger(Number(points)) && Number(points) ? { op: task.op, teamId: task.teamId, points: Number(points), reason } : undefined
    : task.op === 'rank' ? level.length ? { op: task.op, ...(seeds ? { group: seeds.id } : {}), teamIds: ranked, reason } : undefined
    : { op: task.op, teamId: task.teamId, reason };
  const key = JSON.stringify(command && { ...command, reason: '' }), preview = useMemo(() => command ? previewArrangement(state, { type: 'adjust-tournament', tournamentId: event.id, command: { ...command, reason: '预览' } }) : undefined, [key, state]);
  const spare = state.teams.filter(t => !used.has(t.id) && !isPlaceholder(t)), swiss = event.config.format === 'swiss';
  const title = { 'replace-team': '换队', 'withdraw-team': '退赛', 'reinstate-team': '恢复参赛', points: '加减分', rank: '同分时排在前面' }[task.op];
  const left = matches.filter(m => ['ready', 'waiting'].includes(m.tournament!.state) && [m.blueTeamId, m.redTeamId].includes(task.teamId)).length;
  async function apply() { if (!command) return; const failed = await run({ type: 'adjust-tournament', tournamentId: event.id, command, expectedConfigVersion: version }, `${name}：${title}已生效`); if (failed) setError(failed); else close(); }
  return <Dialog title={`${title} · ${name}`} onClose={close}><form onSubmit={e => { e.preventDefault(); void apply(); }}><div className="tc-dialog-body">
    {stale && <StaleNote reload={close} />}
    <p>{task.op === 'replace-team' ? spare.length ? `新队接手${name}尚未开打的比赛${scored ? '，并继承现在的积分' : ''}。已存档的逐局记录保留原队名。` : '战队库里没有可以接替的队伍，请先在“战队与选手”里新增。' : task.op === 'withdraw-team' ? swiss ? `${name}已排定的未赛场次会判对手获胜${left ? `，共 ${left} 场` : ''}，后续轮次不再配对。之后可以恢复参赛。` : `${name}尚未开打的比赛会判对手获胜${left ? `，目前已排定 ${left} 场` : ''}。之后可以恢复参赛。` : task.op === 'reinstate-team' ? `因退赛判负的比赛会回到未赛，${name}可以继续参赛。` : task.op === 'points' ? '加减的分数会计入积分和名次。' : level.length ? `这几队同为 ${own!.points} 分，按下面的先后排名。积分不同以后不再生效。` : `现在没有与${name}积分相同的队伍。`}</p>
    <fieldset disabled={busy || stale}>
      {task.op === 'replace-team' && <label className="field"><span>由哪支队接替</span><select aria-label="由哪支队接替" required disabled={!spare.length} value={target} onChange={e => setTarget(e.target.value)}><option value="">请选择</option>{spare.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
      {task.op === 'points' && <label className="field"><span>分数（减分填负数）</span><input type="number" required min={-99} max={99} step={1} value={points} onChange={e => setPoints(e.target.value)} /></label>}
      {task.op === 'rank' && level.length > 0 && <ol className="tc-order">{ranked.map((id, i) => <li key={id}><i>{i + 1}</i><span title={teamName(id)}>{teamName(id)}</span>
        <button type="button" className="icon-button" aria-label={`上移${teamName(id)}`} disabled={!i} onClick={() => swap(i - 1)}><ArrowUp size={14} /></button><button type="button" className="icon-button" aria-label={`下移${teamName(id)}`} disabled={i === ranked.length - 1} onClick={() => swap(i)}><ArrowDown size={14} /></button></li>)}</ol>}
      <label className="field"><span>原因</span><input required maxLength={300} value={reason} onChange={e => setReason(e.target.value)} /></label>
    </fieldset>
    <Impact desk={desk} preview={preview} /><ErrorNote text={error} /></div>
    <footer><button type="button" className="button" onClick={close}>取消</button><button className="button primary" disabled={!command || !reason.trim() || !!preview?.error || busy || stale}>{busy ? '正在保存…' : `确认${title === '同分时排在前面' ? '' : title}`}</button></footer></form></Dialog>;
}

export function AddMatch({ desk, close }: { desk: Desk; close: () => void }) {
  const { state, event, matches, run, busy } = desk, minutes = event.config.schedule?.minutes, free = Math.max(desk.now, ...matches.filter(m => m.status !== 'finished').map(m => Date.parse(m.scheduledAt) + (minutes?.[m.format as BestOf] ?? event.config.intervalMinutes) * 60000));
  const [label, setLabel] = useState(''), [blue, setBlue] = useState<TournamentEntry | null>(null), [red, setRed] = useState<TournamentEntry | null>(null), [date, setDate] = useState(localDate(Math.ceil(free / 300000) * 300000)), [venue, setVenue] = useState(event.config.schedule?.venues[0] ?? ''), [format, setFormat] = useState<BestOf>(event.config.bestOf), [scope, setScope] = useState(''), [reason, setReason] = useState(''), [error, setError] = useState<string>();
  const { version, stale } = useBaseVersion(state.production?.configVersion, true), scopes = event.groups.length ? event.groups.map(g => ({ id: g.id, text: `计入 ${g.id} 组积分` })) : ['round-robin', 'swiss'].includes(event.config.format) ? [{ id: 'all', text: '计入积分' }] : [];
  const ready = label.trim() && blue && red && date && reason.trim();
  const command = ready ? { op: 'add-match' as const, label, blue: blue!, red: red!, format, scheduledAt: new Date(date).toISOString(), ...(venue.trim() ? { venue } : {}), counts: !!scope, ...(scope && scope !== 'all' ? { group: scope } : {}), reason } : undefined;
  const preview = useMemo(() => command ? previewArrangement(state, { type: 'arrange-tournament', tournamentId: event.id, command }) : undefined, [JSON.stringify(command), state]);
  async function apply() { if (!command) return; const failed = await run({ type: 'arrange-tournament', tournamentId: event.id, command, expectedConfigVersion: version }, '已加一场比赛'); if (failed) setError(failed); else close(); }
  return <Dialog title="加一场" onClose={close}><form onSubmit={e => { e.preventDefault(); void apply(); }}><div className="tc-dialog-body">{stale && <StaleNote reload={close} />}<fieldset className="tc-form-grid" disabled={busy || stale}>
    <label className="field" data-wide><span>场次名称</span><input required maxLength={80} placeholder="例如：A 组第二名加赛" value={label} onChange={e => setLabel(e.target.value)} /></label>
    <EntrySelect desk={desk} label="蓝方" value={blue} onChange={setBlue} /><EntrySelect desk={desk} label="红方" value={red} onChange={setRed} />
    <label className="field"><span>开赛时间</span><input type="datetime-local" required value={date} onChange={e => setDate(e.target.value)} /></label><label className="field"><span>直播台</span><input maxLength={80} value={venue} onChange={e => setVenue(e.target.value)} /></label>
    <label className="field"><span>局数</span><select aria-label="局数" value={format} onChange={e => setFormat(e.target.value as BestOf)}>{tournamentBestOf.map(f => <option key={f}>{f}</option>)}</select></label>
    {scopes.length > 0 && <label className="field"><span>积分</span><select aria-label="积分" value={scope} onChange={e => setScope(e.target.value)}><option value="">不计入积分</option>{scopes.map(s => <option key={s.id} value={s.id}>{s.text}</option>)}</select></label>}
    <label className="field" data-wide><span>原因</span><input required maxLength={300} value={reason} onChange={e => setReason(e.target.value)} /></label></fieldset>
    <Impact desk={desk} preview={preview} /><ErrorNote text={error} /></div>
    <footer><button type="button" className="button" onClick={close}>取消</button><button className="button primary" disabled={!command || !!preview?.error || busy || stale}>{busy ? '正在保存…' : '加入赛程'}</button></footer></form></Dialog>;
}
/** The two sample teams every new installation starts with. */
export const isPlaceholder = (team: Team) => ['蓝方', '红方'].includes(team.name) && !team.players.length;
