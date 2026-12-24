import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Shuffle, X } from 'lucide-react';
import type { BroadcastAction, BroadcastState, Match, Team } from '../../../shared/types';
import type { BestOf, Tournament, TournamentConfig, TournamentFormat } from '../../../shared/tournament-types';
import { buildTournament, tournamentFormats } from '../../../shared/tournaments';
import { drawChanged, protectedMatchIds, tournamentBestOf } from '../../../shared/tournament-edit';
import { defaultSchedule, validateSchedule } from '../../../shared/tournament-schedule';
import { matchDays, takesPlace } from '../../../shared/tournament-focus';
import { dayText, ErrorNote, localDate, sideText, StaleNote, timeText } from './common';
import { GroupBoard, type Groups } from './GroupBoard';
import { ScheduleFields } from './ScheduleFields';
import { isPlaceholder } from './TeamsView';

export type SetupMode = 'create' | 'edit' | 'copy';
type Entrant = { key: string; name: string; isNew?: true };
const steps = ['队伍', '赛制', '名称与时间'] as const;
const descriptions: Record<TournamentFormat, string> = {
  'single-elimination': '输一场就出局，场次最少。', 'double-elimination': '输一场后进败者组，再输才出局。每队至少打两场。',
  'round-robin': '每队都交手，按积分排名。', 'groups-knockout': '先分组循环，再进淘汰赛。', swiss: '战绩相近的队伍对阵，适合队伍多、时间少。',
};
const snake = (count: number, groups: number) => Array.from({ length: count }, (_, i) => { const band = Math.floor(i / groups), at = i % groups; return band % 2 ? groups - 1 - at : at; });
function matchTotal(format: TournamentFormat, n: number, c: TournamentConfig): string {
  if (n < 2) return '';
  if (format === 'single-elimination') return `${n - 1} 场`;
  if (format === 'double-elimination') return c.grandFinalReset ? `${2 * n - 2} 到 ${2 * n - 1} 场` : `${2 * n - 2} 场`;
  if (format === 'round-robin') return `${n * (n - 1) / 2 * c.legs} 场`;
  if (format === 'swiss') return `${Math.floor(n / 2) * Math.min(c.swissRounds, n - 1)} 场`;
  const groups = c.format === format ? c.groupCount : suggested(n).groupCount, advance = c.format === format ? c.advancePerGroup : suggested(n).advancePerGroup;
  if (n < 4 || n < groups * 2) return '至少 4 队';
  const sizes = c.format === format && c.grouping?.length === n ? c.grouping.reduce((all, g) => { all[g] = (all[g] ?? 0) + 1; return all; }, [] as number[]) : snake(n, groups).reduce((all, g) => { all[g] = (all[g] ?? 0) + 1; return all; }, [] as number[]);
  return `${sizes.reduce((sum, size) => sum + size * (size - 1) / 2 * c.legs, 0) + groups * advance - 1} 场`;
}
const suggested = (n: number) => { const groupCount = n >= 32 ? 8 : n >= 12 ? 4 : 2; return { groupCount, advancePerGroup: Math.min(2, Math.floor(n / groupCount)) || 1, swissRounds: Math.max(1, Math.min(n - 1, Math.ceil(Math.log2(Math.max(2, n))))) }; };
const nextHour = (now: number) => new Date(Math.ceil(now / 3600000) * 3600000);

export function SetupWizard({ state, event, mode, now, canEdit, busy, run, close, saved }: {
  state: BroadcastState; event?: Tournament; mode: SetupMode; now: number; canEdit: boolean; busy: boolean;
  run: (action: BroadcastAction, message: string) => Promise<string | undefined>; close: () => void; saved: (id?: string) => void;
}) {
  const editing = mode === 'edit' ? event : undefined, offset = -new Date().getTimezoneOffset();
  const load = (): { config: TournamentConfig; entrants: Entrant[] } => {
    const start = nextHour(now), schedule = defaultSchedule(offset);
    const config: TournamentConfig = event && mode !== 'create' ? structuredClone(event.config) : { name: '', format: 'single-elimination', teamIds: [], bestOf: 'BO3', finalBestOf: 'BO5', startAt: start.toISOString(), intervalMinutes: 90, legs: 1, groupCount: 2, advancePerGroup: 2, swissRounds: 3, grandFinalReset: true, schedule };
    if (mode === 'copy') { config.name = `${config.name.slice(0, 95)} 副本`; config.startAt = start.toISOString(); config.schedule ??= schedule; }
    return { config, entrants: config.teamIds.map(id => ({ key: id, name: state.teams.find(t => t.id === id)?.name ?? event?.teams.find(t => t.id === id)?.name ?? id })) };
  };
  const [initial] = useState(load), [config, setConfig] = useState(initial.config), [entrants, setEntrants] = useState(initial.entrants);
  const [version, setVersion] = useState(state.production?.configVersion), stale = version !== state.production?.configVersion;
  const [step, setStep] = useState(() => editing && state.schedule.some(m => m.tournament?.tournamentId === editing.id && protectedMatchIds(state, editing).has(m.id)) ? 2 : 0), [leaving, setLeaving] = useState(false), [search, setSearch] = useState(''), [pasting, setPasting] = useState(false), [names, setNames] = useState(''), [confirmed, setConfirmed] = useState(''), [error, setError] = useState<string>();
  const set = (patch: Partial<TournamentConfig>) => setConfig(c => ({ ...c, ...patch }));
  const rows = editing ? state.schedule.filter(m => m.tournament?.tournamentId === editing.id) : [], locked = editing ? protectedMatchIds(state, editing) : new Set<string>();
  const fixed = rows.some(m => locked.has(m.id));

  /** Any change to the entry list invalidates a hand-made grouping. */
  const roster = (next: Entrant[]) => {
    setEntrants(next); setError(undefined);
    setConfig(c => ({ ...c, grouping: undefined, ...(c.format === 'groups-knockout' || c.format === 'swiss' ? {} : suggested(next.length)) }));
  };
  const move = (from: number, to: number) => { const next = [...entrants], [item] = next.splice(from, 1); next.splice(to, 0, item); roster(next); };
  const shuffle = <T,>(items: T[]) => { const next = [...items]; for (let i = next.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [next[i], next[j]] = [next[j], next[i]]; } return next; };
  const library = state.teams.filter(t => !isPlaceholder(t)), visible = library.filter(t => `${t.name} ${t.tag}`.toLowerCase().includes(search.trim().toLowerCase()));
  const lines = [...new Set(names.split(/\r?\n/).map(n => n.trim()).filter(Boolean))];
  const known = (name: string) => library.find(t => t.name.toLowerCase() === name.toLowerCase()) ?? library.find(t => t.tag.toLowerCase() === name.toLowerCase());
  const matched = lines.filter(known).length;
  function paste() {
    const added = lines.map((name): Entrant => { const team = known(name); return team ? { key: team.id, name: team.name } : { key: `new:${name}`, name, isNew: true }; });
    roster([...entrants, ...added.filter((e, i) => !entrants.some(old => old.key === e.key) && added.findIndex(other => other.key === e.key) === i)]);
    setNames(''); setPasting(false);
  }

  const fallback = `${new Date(config.startAt || now).getMonth() + 1} 月 ${new Date(config.startAt || now).getDate()} 日赛事`;
  const full: TournamentConfig = { ...config, name: config.name.trim() || fallback, teamIds: entrants.map(e => e.key), ...(config.format === 'groups-knockout' ? {} : { grouping: undefined }) };
  const redraw = !!editing && drawChanged(editing.config, full), fingerprint = JSON.stringify(full);
  const teams = useMemo(() => [...state.teams, ...(event?.teams.filter(t => !state.teams.some(s => s.id === t.id)) ?? []), ...entrants.filter(e => e.isNew).map((e): Team => ({ id: e.key, name: e.name, tag: e.name.slice(0, 12), color: '#70d7c2', players: [] }))], [state.teams, event, entrants]);
  const problem = entrants.length < 2 ? { step: 0, text: '至少选择 2 支队伍。' } : entrants.length > 64 ? { step: 0, text: '一届赛事最多 64 支队伍。' } : entrants.some(e => e.name.length > 80) ? { step: 0, text: '队名最多 80 个字。' } : !config.startAt ? { step: 2, text: '请填写首场时间。' } : undefined;
  const preview = useMemo(() => {
    if (problem) return { problem };
    try { if (full.schedule) validateSchedule(full.schedule); } catch (e) { return { problem: { step: 2, text: e instanceof Error ? e.message : '请检查时间设置。' } }; }
    try { return { value: buildTournament('preview', full, teams) }; } catch (e) { return { problem: { step: 1, text: e instanceof Error ? e.message : '请检查赛制设置。' } }; }
  }, [fingerprint, teams]);
  const name = (id?: string) => entrants.find(e => e.key === id)?.name ?? '待定';
  // While the number is being typed the board shows whole groups; the check below reports an unusable number.
  const groupCount = Math.max(0, Math.min(16, Math.floor(config.groupCount || 0)));
  const groups: Groups = useMemo(() => { const grouping = full.grouping?.length === entrants.length ? full.grouping : snake(entrants.length, groupCount); return Array.from({ length: groupCount }, (_, g) => ({ id: String.fromCharCode(65 + g), teamIds: entrants.filter((_, i) => grouping[i] === g).map(e => e.key) })); }, [entrants, full.grouping, groupCount]);
  // The order inside a group is its seed order, so the entry list takes it over as well.
  const regroup = (next: Groups) => {
    const grouping = entrants.map(e => next.findIndex(g => g.teamIds.includes(e.key))), place = next.map(() => 0), byKey = new Map(entrants.map(e => [e.key, e]));
    setEntrants(grouping.map(g => byKey.get(next[g].teamIds[place[g]++])!)); set({ grouping });
  };
  const ready = !!preview.value && canEdit && !busy && !stale && (!redraw || !fixed && confirmed === fingerprint);
  async function submit() {
    if (!ready) return;
    const fresh = entrants.filter(e => e.isNew).map(e => e.name);
    // The server gives new teams their real ids, in the seed positions marked here.
    const teamIds = entrants.map(e => e.isNew ? `new:${fresh.indexOf(e.name)}` : e.key), payload = { config: { ...full, teamIds }, ...(fresh.length ? { newTeamNames: fresh } : {}), expectedConfigVersion: version };
    const failed = editing ? await run({ type: 'update-tournament', tournamentId: editing.id, confirmRedraw: redraw, ...payload }, redraw ? '已重新生成全部对阵' : '赛事设置已保存')
      : await run({ type: 'create-tournament', ...payload }, '赛事已生成');
    if (failed) setError(failed); else saved(editing?.id);
  }
  const dirty = JSON.stringify([config, entrants]) !== JSON.stringify([initial.config, initial.entrants]), leave = () => { if (dirty) setLeaving(true); else close(); };
  const days = preview.value ? matchDays(preview.value.tournament, preview.value.matches) : [];
  const usedFormats = [...new Set([config.bestOf, ...(['round-robin', 'swiss'].includes(config.format) ? [] : [config.finalBestOf])])].sort();
  const timing = !editing || redraw;

  return <section className="tc-setup" aria-label={editing ? '编辑赛事' : '新建赛事'}>
    <header><h2>{editing ? '编辑赛事' : mode === 'copy' ? '复制新建' : '新建赛事'}</h2>
      <ol>{steps.map((label, i) => <li key={label}><button type="button" aria-current={step === i ? 'step' : undefined} onClick={() => setStep(i)}><b>{i + 1}</b>{label}</button></li>)}</ol>
      <button type="button" className="button small" disabled={busy} onClick={leave}>{editing ? '返回赛事' : '取消'}</button></header>
    <div className="tc-setup-body">
      <div className="tc-setup-main domain-scroll">
        {stale && <StaleNote reload={() => { const next = load(); if (editing) { setConfig(next.config); setEntrants(next.entrants); } setVersion(state.production?.configVersion); setConfirmed(''); }} />}
        {fixed && step < 2 && <p className="tc-note">赛事已有赛果，队伍和赛制不能整体修改。单独换队、退赛或改对阵，请在“队伍”和“赛程”里操作。</p>}
        <fieldset disabled={busy || !canEdit || stale || fixed && step < 2}>
          {step === 0 && <div className="tc-setup-teams">
            <section><header><h3>战队库</h3><input type="search" aria-label="搜索战队" placeholder="搜索队名或缩写" value={search} onChange={e => setSearch(e.target.value)} /></header>
              <div className="tc-library">{visible.map(t => <label className="tc-check" key={t.id}><input type="checkbox" checked={entrants.some(e => e.key === t.id)} onChange={e => roster(e.target.checked ? [...entrants, { key: t.id, name: t.name }] : entrants.filter(x => x.key !== t.id))} /><span title={t.name}>{t.name}</span></label>)}</div>
              {!visible.length && <p className="tc-hint">{library.length ? '没有匹配的战队。' : '战队库还是空的，可以直接粘贴名单。'}</p>}
              {visible.length > 1 && <button type="button" className="text-button" onClick={() => roster([...entrants, ...visible.filter(t => !entrants.some(e => e.key === t.id)).map(t => ({ key: t.id, name: t.name }))])}>全部加入</button>}
              {pasting || !library.length ? <div className="tc-paste"><label className="field"><span>粘贴名单，每行一队</span><textarea rows={6} value={names} onChange={e => setNames(e.target.value)} placeholder={'青山\n流水\n星河'} /></label><div className="tc-actions"><button type="button" className="button small" disabled={!lines.length} onClick={paste}>加入名单</button>{lines.length > 0 && <small>已有 {matched} 队，新建 {lines.length - matched} 队</small>}</div></div>
                : <button type="button" className="button small" onClick={() => setPasting(true)}>粘贴名单</button>}
            </section>
            <section><header><h3>参赛名单 · {entrants.length} 队</h3><div className="tc-actions"><button type="button" className="button small" disabled={entrants.length < 2} onClick={() => roster(shuffle(entrants))}><Shuffle size={14} />随机抽签</button><button type="button" className="button small ghost" disabled={!entrants.length} onClick={() => roster([])}>清空</button></div></header>
              {entrants.length > 0 && <p className="tc-hint">顺序就是种子顺序，可以拖动调整。</p>}
              <ol className="tc-seeds">{entrants.map((e, i) => <li key={e.key} draggable={!fixed} onDragStart={ev => { ev.dataTransfer.setData('text/x-guanlan-seed', String(i)); ev.dataTransfer.effectAllowed = 'move'; }} onDragOver={ev => ev.preventDefault()} onDrop={ev => { ev.preventDefault(); const from = ev.dataTransfer.getData('text/x-guanlan-seed'); if (from !== '' && Number(from) !== i) move(Number(from), i); }}>
                <i>{i + 1}</i><span title={e.name}>{e.name}</span>{e.isNew && <small className="gl-tag">新建</small>}
                <button type="button" className="icon-button" aria-label={`上移${e.name}`} disabled={!i} onClick={() => move(i, i - 1)}><ArrowUp size={14} /></button><button type="button" className="icon-button" aria-label={`下移${e.name}`} disabled={i === entrants.length - 1} onClick={() => move(i, i + 1)}><ArrowDown size={14} /></button><button type="button" className="icon-button" aria-label={`移出${e.name}`} onClick={() => roster(entrants.filter(x => x !== e))}><X size={14} /></button></li>)}</ol>
              {!entrants.length && <p className="tc-hint">从左边勾选战队，或粘贴名单。</p>}
            </section></div>}
          {step === 1 && <>
            <div className="tc-formats" role="radiogroup" aria-label="赛制">{(Object.keys(tournamentFormats) as TournamentFormat[]).map(format => <label key={format}><input type="radio" name="tc-format" checked={config.format === format} onChange={() => set({ format, ...suggested(entrants.length), grouping: undefined })} /><span><strong>{tournamentFormats[format]}</strong><small>{descriptions[format]}</small></span><b>{matchTotal(format, entrants.length, config)}</b></label>)}</div>
            <div className="tc-form-grid">
              {['round-robin', 'groups-knockout'].includes(config.format) && <label className="field"><span>循环次数</span><select aria-label="循环次数" value={config.legs} onChange={e => set({ legs: Number(e.target.value) as 1 | 2 })}><option value={1}>单循环</option><option value={2}>双循环（交换蓝红方）</option></select></label>}
              {config.format === 'groups-knockout' && <><label className="field"><span>组数</span><input type="number" min={2} max={16} value={config.groupCount || ''} onChange={e => set({ groupCount: Number(e.target.value), grouping: undefined })} /></label><label className="field"><span>每组晋级</span><input type="number" min={1} max={32} value={config.advancePerGroup || ''} onChange={e => set({ advancePerGroup: Number(e.target.value) })} /></label></>}
              {config.format === 'swiss' && <label className="field"><span>轮数</span><input type="number" min={1} max={63} value={config.swissRounds || ''} onChange={e => set({ swissRounds: Number(e.target.value) })} /></label>}
              {config.format === 'double-elimination' && <label className="tc-check" data-wide><input type="checkbox" checked={config.grandFinalReset} onChange={e => set({ grandFinalReset: e.target.checked })} /><span>败者组冠军赢下总决赛时，加打一场重置场</span></label>}
            </div>
            {config.format === 'groups-knockout' && entrants.length >= 4 && groups.length > 1 && <section className="tc-setup-groups"><header><h3>分组</h3><div className="tc-actions"><button type="button" className="button small" onClick={() => set({ grouping: undefined })}>按种子分组</button><button type="button" className="button small" onClick={() => set({ grouping: shuffle(snake(entrants.length, groupCount)) })}><Shuffle size={14} />随机抽签</button></div></header><GroupBoard groups={groups} teamName={name} onChange={regroup} /></section>}
          </>}
          {step === 2 && <div className="tc-form-grid">
            <label className="field" data-wide><span>赛事名称</span><input maxLength={100} placeholder={fallback} value={config.name} onChange={e => set({ name: e.target.value })} /></label>
            <label className="field"><span>常规局数</span><select aria-label="常规局数" value={config.bestOf} onChange={e => set({ bestOf: e.target.value as BestOf })}>{tournamentBestOf.map(f => <option key={f}>{f}</option>)}</select></label>
            {!['round-robin', 'swiss'].includes(config.format) && <label className="field"><span>{config.format === 'double-elimination' ? '总决赛局数' : '决赛局数'}</span><select aria-label={config.format === 'double-elimination' ? '总决赛局数' : '决赛局数'} value={config.finalBestOf} onChange={e => set({ finalBestOf: e.target.value as BestOf })}>{tournamentBestOf.map(f => <option key={f}>{f}</option>)}</select></label>}
            {timing ? <><label className="field" data-wide><span>首场时间</span><input type="datetime-local" required value={localDate(config.startAt)} onChange={e => set({ startAt: e.target.value ? new Date(e.target.value).toISOString() : '' })} /></label>
              <div className="tc-setup-schedule" data-wide><ScheduleFields value={config.schedule ?? defaultSchedule(offset)} used={usedFormats} onChange={schedule => set({ schedule })} /></div></>
              : <p className="tc-hint" data-wide>局数的改动只用于未赛场次。要调整时间，请在“赛程”里使用“重排未赛场次”。</p>}
          </div>}
        </fieldset>
      </div>
      <aside className="tc-preview domain-scroll" aria-label="预览" aria-live="polite"><h3>预览</h3>
        {preview.problem ? <button type="button" className="tc-note" data-tone="warn" onClick={() => setStep(preview.problem!.step)}>{preview.problem.text}</button> : preview.value && <>
          <strong>{full.name}</strong><p>{tournamentFormats[config.format]} · {entrants.length} 队 · {matchTotal(config.format, entrants.length, config)}</p>
          {timing && <section><h4>每天安排</h4><ul>{days.slice(0, 14).map(d => <li key={d.key}><span>{dayText(d.key)}</span><b>{d.matches.length} 场</b><small>{timeText(d.matches[0].scheduledAt)} 开始</small></li>)}</ul>{days.length > 14 && <small>共 {days.length} 天</small>}</section>}
          <section><h4>首轮对阵</h4><ul>{firstRound(preview.value.matches).map(m => <li key={m.id}><span>{sideText(m, 'blue', { matches: [], teamName: name })} 对 {sideText(m, 'red', { matches: [], teamName: name })}</span></li>)}</ul></section></>}
      </aside>
    </div>
    <footer>{redraw && preview.value && !fixed && <label className="tc-check tc-redraw"><input type="checkbox" checked={confirmed === fingerprint} onChange={e => setConfirmed(e.target.checked ? fingerprint : '')} /><span>重新生成全部对阵。原来的时间、直播台、备注和人工调整会清除。</span></label>}
      <ErrorNote text={error} />{leaving ? <div className="tc-actions" role="alert"><span>还有未保存的修改。</span><button type="button" className="button" onClick={() => setLeaving(false)}>继续编辑</button><button type="button" className="button danger" onClick={close}>放弃并离开</button></div> : <div className="tc-actions">{step > 0 && <button type="button" className="button" onClick={() => setStep(step - 1)}>上一步</button>}{step < 2 && <button type="button" className={`button ${editing ? '' : 'primary'}`} onClick={() => setStep(step + 1)}>下一步：{steps[step + 1]}</button>}
        {(step === 2 || editing) && <button type="button" className="button primary" disabled={!ready} onClick={() => void submit()}>{busy ? '正在保存…' : editing ? '保存修改' : '生成赛事'}</button>}</div>}</footer>
  </section>;
}
const firstRound = (matches: Match[]) => matches.filter(m => m.tournament!.round === 1 && takesPlace(m) && m.blueTeamId && m.redTeamId).slice(0, 16);
