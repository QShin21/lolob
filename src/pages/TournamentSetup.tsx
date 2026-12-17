import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { BroadcastAction, BroadcastState } from '../../shared/types';
import type { BestOf, Tournament, TournamentConfig, TournamentFormat } from '../../shared/tournament-types';
import { buildTournament, tournamentFormats } from '../../shared/tournaments';
import { drawChanged, protectedMatchIds, scheduleOpen, tournamentBestOf as formats } from '../../shared/tournament-edit';
import { dateText, localDate } from './TournamentEditors';

export type SetupMode = 'create' | 'edit' | 'copy';

export function TournamentSetup({ state, event, mode, canEdit, busy, run, close, saved }: {
  state: BroadcastState; event?: Tournament; mode: SetupMode; canEdit: boolean; busy: boolean;
  run: (action: BroadcastAction, message: string, after?: () => void) => Promise<void>;
  close: () => void; saved: (id: string) => void;
}) {
  const [version, setVersion] = useState(state.production?.configVersion);
  const [confirmed, setConfirmed] = useState('');
  const [search, setSearch] = useState('');
  const [config, setConfig] = useState<TournamentConfig>(() => {
    const startAt = new Date(Math.ceil(Date.now() / 60000) * 60000).toISOString();
    if (mode === 'edit' && event) return structuredClone(event.config);
    if (mode === 'copy' && event) return { ...structuredClone(event.config), name: event.config.name.slice(0,95) + ' 副本', startAt };
    return { name: '', format: 'single-elimination', teamIds: state.teams.slice(0,64).map(t => t.id), bestOf: 'BO3',
      finalBestOf: 'BO5', startAt, intervalMinutes: 90, legs: 1, groupCount: 2, advancePerGroup: 2, swissRounds: 3, grandFinalReset: true };
  });
  const teamName = (id: string) => state.teams.find(t => t.id === id)?.name ?? '待定';
  const editing = mode === 'edit' && event;
  const rows = editing ? state.schedule.filter(m => m.tournament?.tournamentId === editing.id) : [];
  const locked = editing ? protectedMatchIds(state, editing) : new Set<string>();
  const fixed = rows.some(m => locked.has(m.id));
  const openCount = rows.filter(m => scheduleOpen(m,locked)).length;
  const stale = version !== state.production?.configVersion;
  const [names, setNames] = useState('');
  const newNames = names.split(/\r?\n/).map(n => n.trim()).filter(Boolean);
  const preview = useMemo(() => {
    try {
      const entries = names.split(/\r?\n/).map(n => n.trim()).filter(Boolean);
      if (new Set(entries).size !== entries.length) throw new Error('批量战队名称重复');
      if (entries.some(n => n.length > 80)) throw new Error('战队名称最多 80 字');
      if (state.teams.length + entries.length > 256) throw new Error('战队库最多支持 256 支战队');
      const added = entries.map((name, i) => ({ id: `preview-team-${i}`, name, tag: name.slice(0, 12), color: '#70d7c2', players: [] }));
      return { value: buildTournament('preview', { ...config, teamIds: [...config.teamIds, ...added.map(t => t.id)] }, [...state.teams, ...added]), error: '' };
    } catch (e) { return { value: undefined, error: e instanceof Error ? e.message : '请补充赛事设置' }; }
  }, [config, names, state.teams]);
  const change = <K extends keyof TournamentConfig>(key: K, value: TournamentConfig[K]) => setConfig(c => ({ ...c, [key]: value }));
  const redraw = !!editing && (drawChanged(editing.config,config) || newNames.length > 0);
  const reflow = !!editing && (Date.parse(editing.config.startAt) !== Date.parse(config.startAt) || editing.config.intervalMinutes !== config.intervalMinutes);
  const fingerprint = JSON.stringify([config,newNames]);
  const ready = !!preview.value && canEdit && !stale && !busy && (!redraw || (!fixed && confirmed === fingerprint));
  const matching = state.teams.filter(t => [t.name,t.tag].some(field => field.toLowerCase().includes(search.trim().toLowerCase())));
  function submit() {
    if (!ready) return;
    if (editing) {
      void run({ type: 'update-tournament', tournamentId: editing.id, config, newTeamNames: newNames,
        confirmRedraw: redraw && confirmed === fingerprint, expectedConfigVersion: version },
        redraw ? '已按新赛制与种子重新编排' : '赛事设置已保存', () => saved(editing.id));
    } else {
      void run({ type: 'create-tournament', config, newTeamNames: newNames, expectedConfigVersion: version },
        '整届赛事已建立，赛程与晋级规则已保存', () => saved(''));
    }
  }

  return <form className="tournament-create" onSubmit={e => { e.preventDefault(); submit(); }}>
    <header><h2>{editing ? '编辑赛事' : mode === 'copy' ? '复制新建赛事' : '建立整届赛事'}</h2>
      <p>{fixed ? '已有场次载入或记录赛果。可修改赛事名称和待赛安排，重选赛制或队伍请使用“复制新建”。' :
        editing ? '保留原赛果和档案。更改参赛队、种子或赛制需重新编排。' : mode === 'copy' ?
        '沿用原赛制、队伍和种子。新赛事单独排期，比分、场次备注与归档独立保存。' :
        '队伍顺序即种子顺序。资料库中已保存的队标、选手与照片会随对阵载入。'}</p>
    </header>
    {stale && <div role="alert" className="domain-note error tournament-conflict">
      <span>其他操作已更新配置。{editing ? '请重新读入当前赛事，再核对修改。' : '请核对最新队伍后继续。'}</span>
      <button type="button" className="button small" onClick={() => {
        if (editing) { setConfig(structuredClone(editing.config)); setNames(''); }
        setVersion(state.production?.configVersion); setConfirmed('');
      }}>{editing ? '重新读入' : '已核对队伍'}</button>
    </div>}
        <fieldset className="tournament-create-body" disabled={busy || !canEdit}>
          <h3 className="tournament-form-section">赛事与时间</h3>
          <div className="tournament-form-grid">
            <label className="field"><span>赛事名称</span><input required maxLength={100} value={config.name} onChange={e => change('name', e.target.value)} placeholder="例如：2026 秋季邀请赛" /></label>
            <label className="field"><span>赛事形式</span><select aria-label="赛事形式" disabled={fixed} value={config.format} onChange={e => change('format', e.target.value as TournamentFormat)}>{Object.entries(tournamentFormats).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
            <label className="field"><span>常规对阵局数</span><select aria-label="常规对阵局数" value={config.bestOf} onChange={e => change('bestOf', e.target.value as BestOf)}>{formats.map(f => <option key={f}>{f}</option>)}</select></label>
            <label className="field"><span>淘汰赛 / 总决赛局数</span><select aria-label="淘汰赛 / 总决赛局数" disabled={['round-robin','swiss'].includes(config.format)} value={config.finalBestOf} onChange={e => change('finalBestOf', e.target.value as BestOf)}>{formats.map(f => <option key={f}>{f}</option>)}</select></label>
            <label className="field"><span>{editing && fixed ? "待赛首场时间" : "首场开始时间"}</span><input type="datetime-local" required value={localDate(config.startAt)} onChange={e => change('startAt', e.target.value ? new Date(e.target.value).toISOString() : '')} /></label>
            <label className="field"><span>每场预留时间（分钟）</span><input type="number" min={1} max={10080} value={config.intervalMinutes} onChange={e => change('intervalMinutes', Number(e.target.value))} /></label>
            {['round-robin', 'groups-knockout'].includes(config.format) && <label className="field"><span>循环次数</span><select aria-label="循环次数" disabled={fixed} value={config.legs} onChange={e => change('legs', Number(e.target.value) as 1 | 2)}><option value={1}>单循环</option><option value={2}>双循环（交换蓝红方）</option></select></label>}
            {config.format === 'groups-knockout' && <><label className="field"><span>小组数量</span><input type="number" min={2} max={16} disabled={fixed} value={config.groupCount} onChange={e => change('groupCount', Number(e.target.value))} /></label><label className="field"><span>每组晋级队数</span><input type="number" min={1} max={32} disabled={fixed} value={config.advancePerGroup} onChange={e => change('advancePerGroup', Number(e.target.value))} /></label></>}
            {config.format === 'swiss' && <label className="field"><span>瑞士轮轮数</span><input type="number" min={1} max={63} disabled={fixed} value={config.swissRounds} onChange={e => change('swissRounds', Number(e.target.value))} /></label>}
          </div>
          {config.format === 'double-elimination' && <label className="tournament-check"><input type="checkbox" disabled={fixed} checked={config.grandFinalReset} onChange={e => change('grandFinalReset', e.target.checked)} />败者组冠军赢下总决赛时，自动启用重置场</label>}
          <fieldset className="tournament-seed-editor" disabled={fixed}>
          <h3 className="tournament-form-section">参赛队伍与种子</h3>
          <div className="tournament-roster-grid">
            <section>
              <div className="tournament-section-title"><h4>选择已有战队 · {config.teamIds.length}</h4><button type="button" className="button small" onClick={() => change('teamIds', [])}>清空选择</button></div>
              {state.teams.length > 8 && <input className="tournament-team-search" aria-label="搜索可选战队" placeholder="搜索队名或缩写" value={search} onChange={e => setSearch(e.target.value)} />}
              <div className="tournament-team-picker">{matching.map(t => <label className="tournament-check" key={t.id}><input type="checkbox" checked={config.teamIds.includes(t.id)} onChange={e => change('teamIds', e.target.checked ? [...config.teamIds, t.id] : config.teamIds.filter(id => id !== t.id))} /><span>{t.name}</span></label>)}</div>
              <label className="field"><span>批量新建战队（每行一队）</span><textarea rows={5} value={names} onChange={e => setNames(e.target.value)} placeholder={'战队 A\n战队 B\n战队 C'} /></label>
            </section>
            <section>
              <div className="tournament-section-title"><h4>种子顺序</h4></div>
              <ol className="tournament-seeds">
                {config.teamIds.map((id, i) => <li key={id}><span>{teamName(id)}</span><button type="button" className="button small" aria-label={`上移 ${teamName(id)}`} disabled={i === 0} onClick={() => { const ids = [...config.teamIds]; [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; change('teamIds', ids); }}><ArrowUp size={14} /></button><button type="button" className="button small" aria-label={`下移 ${teamName(id)}`} disabled={i === config.teamIds.length - 1} onClick={() => { const ids = [...config.teamIds]; [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]]; change('teamIds', ids); }}><ArrowDown size={14} /></button></li>)}
                {newNames.map((name, i) => <li key={`new-${i}`}><span>{name}</span><small>新建</small></li>)}
              </ol>
              {!config.teamIds.length && !newNames.length && <p className="tournament-muted">勾选左侧战队或批量新建后，这里按种子顺序排列。</p>}
            </section>
          </div>
          </fieldset>
          <div className="tournament-preview" data-ready={!!preview.value} aria-live="polite">
            {preview.value ? <>
              <strong>{config.teamIds.length + newNames.length} 支队伍 · {preview.value.matches.length} 场赛程席位 · {preview.value.matches.filter(m => m.tournament!.state === 'bye').length} 场轮空</strong>
              {editing && !redraw ? <p>{reflow ? '从 ' + dateText(config.startAt) + ' 起重新安排 ' + openCount + ' 场待赛对阵，每场间隔 ' + config.intervalMinutes + ' 分钟。' : '保留所有单场时间。'}更改局数仅应用到相应的待赛场次。</p> :
                <p>从 {dateText(config.startAt)} 起按场次编号排期，每场预留 {config.intervalMinutes} 分钟。</p>}
              {config.format === 'swiss' && <p>每轮结束后按积分配对，优先避免重赛，轮空优先安排给尚未轮空的低分队。</p>}
              {preview.value.tournament.groups.map(g => <p key={g.id}>{g.id} 组　{g.teamIds.map(id => preview.value!.tournament.teams.find(t => t.id === id)?.name).join('、')}</p>)}
              {(!editing || redraw) && <details open={redraw}><summary>查看首轮对阵</summary>
                {preview.value.matches.filter(m => m.tournament!.round === 1 && m.tournament!.state !== 'waiting').map(m => {
                  const name = (id: string) => preview.value!.tournament.teams.find(t => t.id === id)?.name ?? '轮空';
                  return <p key={m.id}>第 {m.tournament!.order + 1} 场　{name(m.blueTeamId)} / {name(m.redTeamId)}</p>;
                })}</details>}
            </> : <p>{preview.error}</p>}
          </div>
        </fieldset>
        {redraw && preview.value && <label className="tournament-check tournament-redraw">
          <input type="checkbox" disabled={busy || fixed} checked={confirmed === fingerprint} onChange={e => setConfirmed(e.target.checked ? fingerprint : '')} />
          确认重新编排 · 原 {rows.length} 场将替换为 {preview.value.matches.length} 场，原单场时间、场地、换边和备注会重置。
        </label>}
        <footer className="tournament-create-footer" aria-label="赛事创建摘要与操作"><div aria-live="polite" data-ready={!!preview.value}><strong>{preview.value?`${config.teamIds.length+newNames.length} 支队伍 · ${preview.value.matches.length} 场赛程 · ${preview.value.matches.filter(m=>m.tournament!.state==='bye').length} 场轮空`:preview.error}</strong><small>{tournamentFormats[config.format]} · 常规 {config.bestOf} · 总决赛 {config.finalBestOf}</small></div>{!preview.value&&<button type="button" className="button small" onClick={event=>{const form=event.currentTarget.closest('form');const field=form?.querySelector<HTMLInputElement>(!config.name.trim()?'input[required]':!config.startAt?'input[type=datetime-local]':'.tournament-team-picker input');field?.focus();field?.scrollIntoView({block:'center'});}}>定位待补充项</button>}<button type="button" className="button" disabled={busy} onClick={close}>返回赛事</button><button type="submit" className="button primary" disabled={!ready}>{busy ? '正在保存…' : editing ? '保存赛事修改' : '生成整届赛事'}</button></footer>
  </form>;
}
