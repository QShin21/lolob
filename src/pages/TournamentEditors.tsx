import { useState } from 'react';
import { ArrowLeftRight, Check, Undo2 } from 'lucide-react';
import type { BroadcastAction, BroadcastState, Match, Team } from '../../shared/types';
import type { BestOf, Tournament, TournamentBatch } from '../../shared/tournament-types';
import { entryLabel, tournamentStates, winTarget } from '../../shared/tournaments';
import { exchangeSeeds, initialPairing, matchLoaded, roundName, scheduleOpen, tournamentBestOf } from '../../shared/tournament-edit';
import { managementId, TeamForm } from './ManagementEditors';

type Editor = {
  state: BroadcastState;
  event: Tournament;
  disabled: boolean;
  onAction: (action: BroadcastAction, message: string, after?: () => void) => Promise<void>;
};
type Name = (id?: string) => string;

export function localDate(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
}

export function dateText(value: string) {
  return new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function opponent(m: Match, side: 'blue' | 'red', state: BroadcastState, teamName: Name) {
  const id = m[side === 'blue' ? 'blueTeamId' : 'redTeamId'];
  const meta = m.tournament!;
  const source = meta.sidesSwapped ? (side === 'blue' ? 'red' : 'blue') : side;
  return id ? teamName(id) : entryLabel(meta[source], state);
}

function StaleDraft({ discard }: { discard: () => void }) {
  return <div className="domain-note error tournament-conflict" role="alert">
    <span>其他操作已更新配置。请核对当前内容，重新读入后再编辑。</span>
    <button className="button small" onClick={discard}>重新读入</button>
  </div>;
}

export function MatchEditor({ state, event, match, locked, disabled, canDirect, teamName, onAction, close }: Editor & {
  match: Match; locked: Set<string>; canDirect: boolean; teamName: Name; close: () => void;
}) {
  const [version] = useState(state.production?.configVersion);
  const meta = match.tournament!;
  const [date, setDate] = useState(localDate(match.scheduledAt));
  const [format, setFormat] = useState(match.format);
  const [label, setLabel] = useState(meta.customLabel ?? '');
  const [venue, setVenue] = useState(meta.venue ?? '');
  const [note, setNote] = useState(meta.note ?? '');
  const [swap, setSwap] = useState(false);
  const [pair, setPair] = useState<[string,string]>([match.blueTeamId,match.redTeamId]);
  const [reason, setReason] = useState('');
  const [clearing, setClearing] = useState(false);
  const target = winTarget(match.format);
  const [blue, setBlue] = useState(String(meta.manualResult?.blue ?? target));
  const [red, setRed] = useState(String(meta.manualResult?.red ?? 0));
  const stale = version !== state.production?.configVersion;
  const hasGames = state.gameResults?.some(r => r.matchId === match.id);
  const loaded = matchLoaded(state, match);
  const editable = scheduleOpen(match, locked);
  const direct = editable && initialPairing(match);
  const selecting = direct && (pair[0] !== match.blueTeamId || pair[1] !== match.redTeamId);
  const invalid = selecting && pair[0] === pair[1];
  const changedSeeds = selecting && !invalid ? exchangeSeeds(event.config.teamIds, [match.blueTeamId, match.redTeamId], pair) : undefined;
  const displaced = event.config.teamIds.filter((id,i) => changedSeeds && changedSeeds[i] !== id && ![match.blueTeamId, match.redTeamId].includes(id));
  const adjusting = date !== localDate(match.scheduledAt) || format !== match.format || selecting || swap ||
    label !== (meta.customLabel ?? '') || venue !== (meta.venue ?? '') || note !== (meta.note ?? '');
  const canRecord = !hasGames && !loaded && ['ready','complete'].includes(meta.state);
  const validScore = [blue,red].every(v => v !== '' && Number.isInteger(Number(v)) && Number(v) >= 0) &&
    Math.max(Number(blue), Number(red)) === target && Math.min(Number(blue), Number(red)) < target;

  function save() {
    if (!date || invalid || !adjusting) return;
    void onAction({
      type: 'reschedule-tournament-match', matchId: match.id, expectedConfigVersion: version,
      scheduledAt: date === localDate(match.scheduledAt) ? match.scheduledAt : new Date(date).toISOString(),
      format, label, venue, note, swapSides: swap, pairing: selecting ? pair : undefined,
    }, '此场安排已保存，后续对阵已核对', close);
  }

  return <div className="tournament-match-editor">
    {stale && <StaleDraft discard={close} />}
    <fieldset disabled={disabled || stale}>
      <h4>第 {meta.order + 1} 场 · 场次安排</h4>
      <div className="tournament-form-grid">
        <label className="field"><span>场次名称</span><input maxLength={80} value={label} onChange={e => setLabel(e.target.value)} placeholder="留空沿用自动名称" /></label>
        <label className="field"><span>场地 / 直播台</span><input maxLength={80} value={venue} onChange={e => setVenue(e.target.value)} placeholder="例如 主舞台" /></label>
        <label className="field"><span>调整开赛时间</span><input type="datetime-local" value={date} disabled={!editable} onChange={e => setDate(e.target.value)} /></label>
        <label className="field"><span>此场局数</span><select aria-label="此场局数" value={format} disabled={!editable} onChange={e => setFormat(e.target.value)}>{tournamentBestOf.map(f => <option key={f}>{f}</option>)}</select></label>
        {direct && (['蓝方战队','红方战队'] as const).map((title,i) => <label className="field" key={title}><span>{title}</span>
          <select aria-label={title} value={pair[i]} onChange={e => { const value = e.target.value; setPair(i ? [pair[0], value] : [value, pair[1]]); }}>
            {event.config.teamIds.map((id,index) => <option key={id} value={id}>{index + 1} · {teamName(id)}</option>)}
          </select></label>)}
        <label className="field tournament-wide"><span>场次备注</span><input maxLength={300} value={note} onChange={e => setNote(e.target.value)} placeholder="供导播和裁判核对，随赛程导出" /></label>
      </div>
      {invalid ? <p className="tournament-warning">请选择两支不同的战队。</p> : displaced.length > 0 ?
        <p className="tournament-warning">将与 {displaced.map(teamName).join('、')} 的原签位互换。保存时会同步更新受影响的场次。</p> :
        !editable ? <p>已载入、已记录或轮空的场次保留原时间、局数和对阵。</p> :
        !direct && <p>蓝方 {opponent(match, swap ? 'red' : 'blue', state, teamName)}　红方 {opponent(match, swap ? 'blue' : 'red', state, teamName)}</p>}
      <div className="domain-actions">
        {editable && <button className="button small" onClick={() => direct ? setPair([pair[1], pair[0]]) : setSwap(!swap)}><ArrowLeftRight size={14} />蓝红换边</button>}
        <button className="button small" disabled={!date || invalid || !adjusting} onClick={save}><Check size={14} />保存安排</button>
      </div>
    </fieldset>
    {canRecord ? <fieldset disabled={disabled || stale || !canDirect}>
      <h4>{meta.manualResult ? '修订大场赛果' : '补录大场赛果'} · {match.format}</h4>
      <p>{!canDirect ? '请由持有主控权的导播操作。' : adjusting ? '请先保存或放弃场次调整，再填写赛果。' :
        meta.manualResult ? '上次记录 · ' + meta.manualResult.reason : '副台完赛后填写比分并推进下一轮。补录不生成逐局数据。'}</p>
      <div className="tournament-form-grid">
        <label className="field"><span>蓝方胜局</span><input type="number" min={0} max={target} value={blue} onChange={e => setBlue(e.target.value)} /></label>
        <label className="field"><span>红方胜局</span><input type="number" min={0} max={target} value={red} onChange={e => setRed(e.target.value)} /></label>
        <label className="field tournament-wide"><span>补录 / 修订原因</span><input maxLength={300} value={reason} onChange={e => setReason(e.target.value)} placeholder="请填写裁判记录或更正依据" /></label>
      </div>
      {!clearing && !validScore && <p className="tournament-warning">获胜一方需达到 {target} 胜，另一方应少于 {target} 胜。</p>}
      {clearing && <p className="tournament-warning">撤销后清空此场的人工比分，后续待赛席位将重新计算。变更原因保留在逐局档案中。</p>}
      <div className="domain-actions">
        {meta.manualResult && <button className="button small" onClick={() => setClearing(!clearing)}><Undo2 size={14} />{clearing ? '取消撤销' : '撤销补录'}</button>}
        {clearing ? <button className="button small danger" disabled={adjusting || !reason.trim()} onClick={() => void onAction({
          type: 'clear-tournament-result', matchId: match.id, expectedConfigVersion: version, reason,
        }, '已撤销人工赛果，后续对阵已重新计算', close)}>确认撤销补录</button> :
        <button className="button small" disabled={adjusting || !validScore || !reason.trim()} onClick={() => void onAction({
          type: 'set-tournament-result', matchId: match.id, expectedConfigVersion: version, blueScore: Number(blue), redScore: Number(red), reason,
        }, '大场赛果已保存，后续对阵已更新', close)}>保存赛果并推进</button>}
      </div>
    </fieldset> : <p>{hasGames ? '此场已保存单局数据，胜方修订请载入此场后在“赛后收尾”操作。' :
      loaded ? '此场已在导播台载入，赛果由对局归档。' : meta.state === 'waiting' ? '前序对阵结束后，可在此补录赛果。' : '本场无需录入比分。'}</p>}
  </div>;
}

export function BatchEditor({ state, event, rows, disabled, onAction, close, teamName }: Editor & {
  rows: Match[]; close: () => void; teamName: Name;
}) {
  const [version] = useState(state.production?.configVersion);
  const [chosen, setChosen] = useState(() => new Set(rows.map(m => m.id)));
  const [mode, setMode] = useState('shift');
  const [date, setDate] = useState(localDate(rows[0]?.scheduledAt ?? event.config.startAt));
  const [interval, setIntervalMinutes] = useState(String(event.config.intervalMinutes));
  const [shift, setShift] = useState('30');
  const [format, setFormat] = useState<BestOf | ''>('');
  const [editVenue, setEditVenue] = useState(false);
  const [venue, setVenue] = useState('');
  const stale = version !== state.production?.configVersion;
  const selected = rows.filter(m => chosen.has(m.id));
  const batch: TournamentBatch = { matchIds: selected.map(m => m.id) };
  if (mode === 'start' && date) { batch.startAt = new Date(date).toISOString(); batch.intervalMinutes = Number(interval); }
  if (mode === 'shift') batch.shiftMinutes = Number(shift);
  if (format) batch.format = format;
  if (editVenue) batch.venue = venue;
  const valid = !!selected.length && (mode !== 'start' || (!!date && interval !== '' && Number.isInteger(+interval) && +interval >= 0 && +interval <= 10080)) &&
    (mode !== 'shift' || (shift !== '' && Number.isInteger(+shift) && Math.abs(+shift) <= 525600)) &&
    !!(format || editVenue || batch.startAt || batch.shiftMinutes);
  const times = new Map(selected.map((m,i) => [m.id, batch.startAt ?
    Date.parse(batch.startAt) + i * Number(interval) * 60000 : Date.parse(m.scheduledAt) + Number(batch.shiftMinutes || 0) * 60000]));
  const rounds = [...new Set(rows.map(roundName))];

  return <div className="tournament-batch">
    <div className="tournament-section-title"><h4>批量排期 · 已选 {selected.length} / {rows.length} 场</h4>
      <button className="button small" onClick={close}>取消排期</button></div>
    {stale && <StaleDraft discard={close} />}
    <p className="tournament-muted">仅列出筛选结果中的未载入待赛场次。按场次编号排期，间隔填 0 可安排多台同时开赛。</p>
    <fieldset disabled={disabled || stale} className="tournament-form-grid">
      <label className="field"><span>调整方式</span><select aria-label="调整方式" value={mode} onChange={e => setMode(e.target.value)}>
        <option value="shift">整体提前 / 延后</option><option value="start">指定首场与间隔</option><option value="keep">保留原时间</option>
      </select></label>
      {mode === 'shift' && <label className="field"><span>平移分钟数（负数提前）</span><input type="number" value={shift} onChange={e => setShift(e.target.value)} min={-525600} max={525600} /></label>}
      {mode === 'start' && <><label className="field"><span>本批首场时间</span><input type="datetime-local" value={date} onChange={e => setDate(e.target.value)} /></label>
        <label className="field"><span>开赛间隔（分钟）</span><input type="number" min={0} max={10080} value={interval} onChange={e => setIntervalMinutes(e.target.value)} /></label></>}
      <label className="field"><span>统一局数</span><select aria-label="统一局数" value={format} onChange={e => setFormat(e.target.value as BestOf | '')}>
        <option value="">保留各场局数</option>{tournamentBestOf.map(f => <option key={f}>{f}</option>)}</select></label>
      <label className="field"><span>场地处理</span><select aria-label="场地处理" value={editVenue ? 'set' : 'keep'} onChange={e => setEditVenue(e.target.value === 'set')}>
        <option value="keep">保留各场场地</option><option value="set">设置或清空场地</option></select></label>
      {editVenue && <label className="field"><span>统一场地 / 直播台</span><input maxLength={80} value={venue} onChange={e => setVenue(e.target.value)} placeholder="留空清除所选场地" /></label>}
    </fieldset>
    <div className="domain-actions">
      <select aria-label="按轮次选择" value="" onChange={e => setChosen(new Set(rows.filter(m => roundName(m) === e.target.value).map(m => m.id)))}>
        <option value="" disabled>按轮次选择</option>{rounds.map(r => <option key={r}>{r}</option>)}
      </select>
      <button className="button small" onClick={() => setChosen(new Set(rows.map(m => m.id)))}>全选待赛</button>
      <button className="button small" onClick={() => setChosen(new Set())}>清空选择</button>
      <button className="button primary" disabled={disabled || stale || !valid} onClick={() => void onAction({
        type: 'update-tournament', tournamentId: event.id, batch, expectedConfigVersion: version,
      }, '已更新 ' + selected.length + ' 场对阵', close)}>应用到 {selected.length} 场</button>
    </div>
    <div className="tournament-batch-rows domain-scroll">
      {rows.map(m => <label key={m.id}>
        <input type="checkbox" checked={chosen.has(m.id)} aria-label={'选择第 ' + (m.tournament!.order + 1) + ' 场'}
          onChange={() => { const next = new Set(chosen); if (!next.delete(m.id)) next.add(m.id); setChosen(next); }} />
        <span>第 {m.tournament!.order + 1} 场 · {roundName(m)}<small>{opponent(m,'blue',state,teamName)} / {opponent(m,'red',state,teamName)}</small></span>
        <span>{dateText(m.scheduledAt)} · {m.format}<small>{m.tournament!.venue || '未指定场地'}</small></span>
        <strong>{chosen.has(m.id) && valid ? <>{dateText(new Date(times.get(m.id)!).toISOString())} · {format || m.format}<small>{(editVenue ? venue.trim() : m.tournament!.venue) || '未指定场地'}</small></> : '—'}</strong>
      </label>)}
    </div>
  </div>;
}

export function TournamentTeams({ state, event, disabled, onAction }: Editor) {
  const [id, setId] = useState(event.config.teamIds[0]);
  const [draft, setDraft] = useState<{team: Team; version?: number}>();
  const [error, setError] = useState('');
  const team = state.teams.find(t => t.id === id);
  if (!team) return <div className="domain-empty">未找到战队，请核对参赛名单。</div>;
  const value = draft?.team ?? team;
  const version = state.production?.configVersion;
  const stale = !!draft && draft.version !== version;
  function discard() { setDraft(undefined); setError(''); }
  function save() {
    const updated = { ...value, name: value.name.trim(), tag: value.tag.trim().toUpperCase(),
      players: value.players.map(p => ({...p, name: p.name.trim(), account: p.account?.trim(), id: p.id ?? managementId()})) };
    if (!updated.name || !updated.tag) return setError('请填写战队名称和缩写。');
    if (updated.players.some(p => !p.name)) return setError('请填写选手播出名称，或移除空白行。');
    void onAction({type: 'set-teams', teams: state.teams.map(t => t.id === updated.id ? updated : t),
      expectedConfigVersion: draft?.version ?? version}, '战队资料已保存，待播名单已同步', discard);
  }
  return <section className="tournament-team-editor">
    <div className="tournament-team-bar">
      <label className="field"><span>参赛战队</span><select aria-label="参赛战队" value={id} disabled={!!draft} onChange={e => { setId(e.target.value); discard(); }}>
        {event.config.teamIds.map((key,i) => {
          const t = state.teams.find(t => t.id===key);
          return <option key={key} value={key}>{i+1} · {key===id ? value.name : t?.name}（{key===id ? value.players.length : t?.players.length ?? 0} 人）</option>;
        })}
      </select></label>
      <p className="tournament-muted">{draft ? '有未保存的修改。保存或放弃草稿后可切换战队。' : '修改同步到战队库和其他赛事。已播画面与已归档单局保留原资料。调整参赛队伍请用“编辑赛事”。'}</p>
    </div>
    {stale && <StaleDraft discard={discard} />}
    {error && <div role="alert" className="domain-note error">{error}</div>}
    <TeamForm value={value} state={state} disabled={disabled || stale} onSave={save} onDiscard={discard}
      onChange={team => { setError(''); setDraft(old => ({team, version: old?.version ?? version})); }} />
  </section>;
}

export function RoundBoard({ matches, state, teamName, open }: {
  matches: Match[]; state: BroadcastState; teamName: Name; open: (match: Match) => void;
}) {
  const columns = new Map<string,Match[]>();
  for (const m of matches) {
    const label = roundName(m);
    if (!columns.has(label)) columns.set(label, []);
    columns.get(label)!.push(m);
  }
  return <div className="tournament-board">
    {[...columns.entries()].map(([label, rows]) => <section key={label}>
      <h3>{label}<small>{rows.length} 场</small></h3>
      <div>{rows.map(m => {
        const meta = m.tournament!;
        return <button key={m.id} className="tournament-card" data-state={meta.state} onClick={() => open(m)}>
          <small>第 {meta.order + 1} 场 · {m.format}<span>{tournamentStates[meta.state]}</span></small>
          {(['blue','red'] as const).map(side => {
            const id = side === 'blue' ? m.blueTeamId : m.redTeamId;
            return <span data-side={side} key={side} data-won={!!id && id === meta.winnerTeamId} data-pending={!id}>
              <strong>{opponent(m,side,state,teamName)}</strong><b>{side === 'blue' ? m.blueScore : m.redScore}</b></span>;
          })}
          <small>{meta.customLabel || dateText(m.scheduledAt)}{meta.venue ? ' · ' + meta.venue : ''}</small>
        </button>;
      })}</div>
    </section>)}
  </div>;
}
