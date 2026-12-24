import { useCallback, useMemo, useState } from 'react';
import { ArrowLeftRight, ArrowRight, ChevronDown, X } from 'lucide-react';
import type { Match } from '../../../shared/types';
import type { TournamentEntry } from '../../../shared/tournament-types';
import { matchLoaded, scheduleOpen, tournamentBestOf } from '../../../shared/tournament-edit';
import { manuallyArranged, pairingPeers, previewArrangement } from '../../../shared/tournament-arrange';
import { advancement, legalScores, takesPlace, tournamentFocus } from '../../../shared/tournament-focus';
import { successors, upperFinalist } from '../../../shared/tournament-sources';
import { programState } from '../../../shared/production';
import { HoldButton } from '../../components/ProductionDesk';
import { BusTag, scheduleBus } from '../ManagementEditors';
import { dateText, entryKey, useDraft, EntrySelect, ErrorNote, hasScore, Impact, localDate, matchNumber, PhaseText, roundText, sideText, sourceOf, StaleNote, useBaseVersion, winnerSide, type Desk } from './common';

export function MatchPanel({ desk, match, close }: { desk: Desk; match: Match; close: () => void }) {
  const { state, matches, open } = desk, meta = match.tournament!;
  const next = useMemo(() => advancement(matches, match), [matches, match]), upcoming = tournamentFocus(state, matches).next.find(m => m.id !== match.id);
  const editable = scheduleOpen(match, desk.locked), preparing = desk.canEdit && (!desk.canDirect || meta.state === 'waiting');
  const drafted = (part: string) => desk.drafts.has(`${part}:${match.id}`);
  return <aside className="tc-panel" aria-label={`${matchNumber(match)}详情`}>
    <header className="tc-panel-head">
      <div><strong>{matchNumber(match)} · {roundText(match)}</strong>
        <small><PhaseText state={state} match={match} /><BusTag bus={scheduleBus(state, programState(state), match.id)} />{manuallyArranged(match) && <span className="gl-tag">人工</span>}</small></div>
      <button type="button" className="icon-button" aria-label="关闭场次" onClick={close}><X size={16} /></button>
    </header>
    <div className="tc-panel-body domain-scroll">
      <div className="tc-versus" data-winner={winnerSide(match)}>
        {(['blue', 'red'] as const).map(side => <div key={side} data-side={side} data-pending={!match[`${side}TeamId`] || undefined}>
          <small>{side === 'blue' ? '蓝方' : '红方'}</small><strong title={sideText(match, side, desk)}>{sideText(match, side, desk)}</strong>
          <b>{hasScore(match) ? match[`${side}Score`] : '–'}</b></div>)}
      </div>
      <p className="tc-panel-facts">{takesPlace(match) ? `${dateText(match.scheduledAt)} · ` : ''}{match.format}{meta.venue ? ` · ${meta.venue}` : ''}{meta.customLabel ? ` · ${meta.customLabel}` : ''}</p>
      {meta.pairingWarning && <p className="tc-note" data-tone="warn">{meta.pairingWarning}</p>}
      <Result key={match.id} desk={desk} match={match} upcoming={upcoming} next={next} />
      <Loader desk={desk} match={match} />
      {(next.winner || next.loser) && <section className="tc-routes" aria-label="晋级去向">
        {next.winner && <button type="button" onClick={() => open(next.winner!.id)}><span>胜者进入{roundText(next.winner)}</span><small>{matchNumber(next.winner)}</small><ArrowRight size={14} /></button>}
        {next.loser && <button type="button" onClick={() => open(next.loser!.id)}><span>败者进入{roundText(next.loser)}</span><small>{matchNumber(next.loser)}</small><ArrowRight size={14} /></button>}
      </section>}
      <Fold key={`arrangement:${match.id}`} title="场次安排" note={drafted('arrangement') ? '有未保存的修改' : meta.note} open={preparing || drafted('arrangement')}><Arrangement key={match.id} desk={desk} match={match} editable={editable} /></Fold>
      <Fold key={`pairing:${match.id}`} title="对阵双方" note={drafted('pairing') ? '有未保存的修改' : manuallyArranged(match) ? '已人工调整' : undefined} open={drafted('pairing') || !takesPlace(match)}><Pairing key={match.id} desk={desk} match={match} editable={!desk.locked.has(match.id)} /></Fold>
    </div>
  </aside>;
}

function Fold({ title, note, open, children }: { title: string; note?: string; open?: boolean; children: React.ReactNode }) {
  const [initial] = useState(open);
  return <details className="tc-fold" ref={useCallback((box: HTMLDetailsElement | null) => { if (box && initial) box.open = true; }, [])}><summary><ChevronDown size={14} /><strong>{title}</strong>{note && <small title={note}>{note}</small>}</summary>{children}</details>;
}

function Loader({ desk, match }: { desk: Desk; match: Match }) {
  const meta = match.tournament!, [error, setError] = useState<string>();
  if (meta.manualResult || meta.walkoverTeamId || matchLoaded(desk.state, match) || !['ready', 'complete'].includes(meta.state)) return null;
  return <section className="tc-load"><HoldButton disabled={!desk.canDirect || desk.busy} onExecute={() => void desk.run({ type: 'load-match', matchId: match.id }, '已载入准备区，切入前请在导播台核对').then(setError)}>按住载入准备区</HoldButton><ErrorNote text={error} /></section>;
}

type Choice = { blue: number; red: number; forfeit?: 'blue' | 'red' };
function Result({ desk, match, upcoming, next }: { desk: Desk; match: Match; upcoming?: Match; next: ReturnType<typeof advancement> }) {
  const { state, canDirect, busy, run, teamName } = desk, meta = match.tournament!;
  const [mode, setMode] = useState<'score' | 'forfeit' | 'clear'>(), [choice, setChoice] = useState<Choice>(), [reason, setReason] = useState('');
  const [error, setError] = useState<string>();
  const { version, stale } = useBaseVersion(state.production?.configVersion, !!choice || !!reason || !!mode);
  const reset = () => { setMode(undefined); setChoice(undefined); setReason(''); setError(undefined); };
  const archived = state.gameResults?.some(r => r.matchId === match.id), recorded = !!meta.manualResult;
  if (meta.state === 'bye' || meta.state === 'skipped') return null;
  const hint = archived ? '这一场已有逐局记录。需要更正时，请载入后在“赛后收尾”修改胜方。' : matchLoaded(state, match) ? '这一场已在导播台，赛果会自动记录。' : meta.state === 'waiting' ? '前序比赛结束后可以记录赛果。' : !canDirect ? '赛果由当前主导播记录。' : '';
  const summary = recorded && <p className="tc-recorded">{meta.manualResult!.forfeit ? `${teamName(match[`${meta.manualResult!.forfeit}TeamId`])}弃权 · ` : ''}{meta.manualResult!.reason} · {dateText(meta.manualResult!.at)}</p>;
  if (hint) return <section className="tc-result">{summary}<p className="tc-hint">{hint}</p></section>;

  const scores = legalScores(match.format), blueName = teamName(match.blueTeamId), redName = teamName(match.redTeamId);
  const winner = choice && (choice.blue > choice.red ? blueName : redName), loser = winner === blueName ? redName : blueName;
  const outcome = choice && winner ? outcomeText(desk, match, next, choice.blue > choice.red ? 'blue' : 'red', winner, loser) : '';
  const quitter = meta.walkoverTeamId && teamName(meta.walkoverTeamId);
  const needsReason = recorded || mode === 'forfeit' || mode === 'clear';
  async function save() {
    if (!choice && mode !== 'clear') return;
    const failed = mode === 'clear'
      ? await run({ type: 'clear-tournament-result', matchId: match.id, reason, expectedConfigVersion: version }, '赛果已撤销，后续对阵已重新计算')
      : await run({ type: 'set-tournament-result', matchId: match.id, expectedConfigVersion: version, ...(choice!.forfeit ? { forfeit: choice!.forfeit } : { blueScore: choice!.blue, redScore: choice!.red }), ...(reason.trim() ? { reason } : {}) }, `${matchNumber(match)}已记录，${winner}获胜`);
    if (failed) setError(failed); else reset();
  }
  if (recorded && !mode) return <section className="tc-result">{summary}
    <div className="tc-actions"><button type="button" className="button small" disabled={busy} onClick={() => setMode('score')}>修改赛果</button><button type="button" className="button small" disabled={busy} onClick={() => setMode('clear')}>撤销赛果</button></div>
    {upcoming && <button type="button" className="tc-next" onClick={() => desk.open(upcoming.id)}><span>下一场</span><strong>{sideText(upcoming, 'blue', desk)} 对 {sideText(upcoming, 'red', desk)}</strong><ArrowRight size={14} /></button>}
  </section>;
  const button = ([blue, red]: [number, number]) => <button type="button" key={`${blue}:${red}`} className="tc-score" aria-pressed={choice?.blue === blue && choice.red === red} disabled={busy} aria-label={`${blueName} ${blue} 比 ${red} ${redName}`} onClick={() => setChoice(choice?.blue === blue && choice.red === red ? undefined : { blue, red })}>{blue}:{red}</button>;
  return <section className="tc-result">
    <h3>{mode === 'clear' ? '撤销赛果' : recorded ? '修改赛果' : meta.walkoverTeamId ? '改为实际赛果' : '记录赛果'}</h3>
    {stale && <StaleNote reload={reset} />}
    {quitter && !mode && <p className="tc-hint">{quitter}已退赛，这一场判对手获胜。要恢复比赛，请在“队伍”里操作“恢复参赛”。</p>}
    <fieldset disabled={busy || stale}>
      {mode === 'clear' ? <p className="tc-hint">撤销后，这一场回到未赛，后续对阵会重新计算。</p>
        : mode === 'forfeit' ? <div className="tc-choice" role="group" aria-label="哪一方弃权"><span>哪一方弃权</span>{(['blue', 'red'] as const).map(side => <button type="button" key={side} className="button small" aria-pressed={choice?.forfeit === side} onClick={() => { const target = scores.blue[0][0]; setChoice({ blue: side === 'blue' ? 0 : target, red: side === 'red' ? 0 : target, forfeit: side }); }}>{side === 'blue' ? blueName : redName}</button>)}</div>
        : <div className="tc-scores"><div role="group" aria-label={`${blueName}获胜`}><small title={blueName}>{blueName}胜</small><div>{scores.blue.map(button)}</div></div><div role="group" aria-label={`${redName}获胜`}><small title={redName}>{redName}胜</small><div>{scores.red.map(button)}</div></div></div>}
      {(choice || mode === 'clear') && <div className="tc-confirm">
        {choice && <p><strong>{blueName} {choice.blue}:{choice.red} {redName}</strong>{outcome && <small>{outcome}</small>}</p>}
        <label className="field"><span>{needsReason ? '原因' : '备注（选填）'}</span><input maxLength={300} value={reason} required={needsReason} onChange={e => setReason(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (!needsReason || reason.trim())) void save(); }} /></label>
        <button type="button" className="button primary" disabled={needsReason && !reason.trim()} onClick={() => void save()}>{busy ? '正在保存…' : mode === 'clear' ? '确认撤销' : mode === 'forfeit' ? '确认判负' : '确认赛果'}</button>
      </div>}
      <ErrorNote text={error} />
      <div className="tc-actions">
        {mode !== 'clear' && <button type="button" className="text-button" onClick={() => { setChoice(undefined); setMode(mode === 'forfeit' ? (recorded ? 'score' : undefined) : 'forfeit'); }}>{mode === 'forfeit' ? '改为填写比分' : '弃权判负'}</button>}
        {(mode || choice) && <button type="button" className="text-button" onClick={reset}>取消</button>}
      </div>
    </fieldset>
  </section>;
}

/** What confirming a result leads to, in one line. */
function outcomeText({ event, matches }: Desk, match: Match, next: ReturnType<typeof advancement>, side: 'blue' | 'red', winner: string, loser: string) {
  const place = (m: Match) => `${roundText(m)}（${matchNumber(m)}）`, meta = match.tournament!;
  // The finalist without a defeat only has to win once.
  const decider = matches.find(m => m.tournament!.resetOf === match.id), upper = decider && upperFinalist(matches, match, successors(event));
  if (decider && match[`${side}TeamId`] !== upper) return `双方进入${place(decider)}`;
  const parts = [next.winner && `${winner}进入${place(next.winner)}`, next.loser && `${loser}进入${place(next.loser)}`].filter(Boolean);
  const last = !['round-robin', 'swiss'].includes(event.config.format) && ['knockout', 'final', 'reset'].includes(meta.stage) && !matches.some(m => ['knockout', 'final', 'reset'].includes(m.tournament!.stage) && m.tournament!.order > meta.order && m.id !== decider?.id);
  return parts.length ? parts.join('，') : last ? `${winner}夺冠` : '';
}

function Arrangement({ desk, match, editable }: { desk: Desk; match: Match; editable: boolean }) {
  const meta = match.tournament!, saved = { date: localDate(match.scheduledAt), venue: meta.venue ?? '', format: match.format, label: meta.customLabel ?? '', note: meta.note ?? '' };
  const [draft, setDraft, changedElsewhere] = useDraft<typeof saved>(desk, `arrangement:${match.id}`, saved), [error, setError] = useState<string>();
  const value = { ...saved, ...draft }, dirty = (Object.keys(draft) as (keyof typeof saved)[]).some(k => draft[k] !== saved[k]);
  const version = desk.state.production?.configVersion, stale = dirty && changedElsewhere;
  // A field typed back to its saved value is no longer a change.
  const set = (patch: Partial<typeof saved>) => setDraft(Object.fromEntries(Object.entries({ ...draft, ...patch }).filter(([k, v]) => v !== saved[k as keyof typeof saved])));
  const venues = [...new Set([...(desk.event.config.schedule?.venues ?? []), ...desk.matches.map(m => m.tournament!.venue ?? '')])].filter(Boolean);
  async function save() {
    const failed = await desk.run({ type: 'reschedule-tournament-match', matchId: match.id, expectedConfigVersion: version, scheduledAt: value.date === saved.date ? match.scheduledAt : new Date(value.date).toISOString(), format: value.format, venue: value.venue, label: value.label, note: value.note }, '场次安排已保存');
    setError(failed); if (!failed) setDraft({});
  }
  return <form className="tc-form" onSubmit={e => { e.preventDefault(); void save(); }}>
    {stale && <StaleNote reload={() => setDraft({})} />}
    <fieldset disabled={!desk.canEdit || desk.busy || stale}>
      <label className="field" data-wide><span>开赛时间</span><input type="datetime-local" required value={value.date} disabled={!editable} onChange={e => set({ date: e.target.value })} /></label>
      <label className="field"><span>直播台</span><input list="tc-venues" maxLength={80} value={value.venue} onChange={e => set({ venue: e.target.value })} /></label>
      <datalist id="tc-venues">{venues.map(v => <option key={v} value={v} />)}</datalist>
      <label className="field"><span>局数</span><select aria-label="局数" value={value.format} disabled={!editable} onChange={e => set({ format: e.target.value })}>{tournamentBestOf.map(f => <option key={f}>{f}</option>)}</select></label>
      <label className="field" data-wide><span>场次名称</span><input maxLength={80} value={value.label} placeholder={meta.label ?? '沿用自动名称'} onChange={e => set({ label: e.target.value })} /></label>
      <label className="field" data-wide><span>备注</span><input maxLength={300} value={value.note} onChange={e => set({ note: e.target.value })} /></label>
      {!editable && <p className="tc-hint">已载入、已记录或轮空的场次，时间和局数保持不变。</p>}
      <ErrorNote text={error} />
      {dirty && <div className="tc-actions"><button className="button small primary" disabled={!value.date}>保存安排</button><button type="button" className="button small" onClick={() => { setDraft({}); setError(undefined); }}>放弃修改</button></div>}
    </fieldset>
  </form>;
}

function Pairing({ desk, match, editable }: { desk: Desk; match: Match; editable: boolean }) {
  const { state, event, run } = desk, meta = match.tournament!, manual = manuallyArranged(match), swiss = meta.stage === 'swiss';
  const current = (side: 'blue' | 'red'): TournamentEntry | null => { const slot = meta.sidesSwapped ? (side === 'blue' ? 'red' : 'blue') : side; return meta.override?.pinned ? null : meta.override?.[slot] ?? null; };
  // An exchange also rewrites the other match, so the whole round is part of what the draft was based on.
  const stored = pairingPeers(desk.matches, match).map(m => [m.id, m.blueTeamId, m.redTeamId, sourceOf(m, 'blue'), sourceOf(m, 'red')]);
  const [draft, setDraft, changedElsewhere] = useDraft<{ blue: TournamentEntry | null; red: TournamentEntry | null }>(desk, `pairing:${match.id}`, stored), [exchange, setExchange] = useState(true), [error, setError] = useState<string>();
  const same = (a: TournamentEntry | null, b: TournamentEntry | null) => (a ? entryKey(a) : '') === (b ? entryKey(b) : '');
  const changed = (['blue', 'red'] as const).filter(side => draft[side] !== undefined && !same(draft[side]!, current(side)));
  const swappable = pairingPeers(desk.matches, match).some(m => m.id !== match.id && !desk.locked.has(m.id) && changed.some(side => { const e = draft[side]; return e?.kind === 'team' && [m.blueTeamId, m.redTeamId].includes(e.teamId); }));
  const version = state.production?.configVersion, stale = changed.length > 0 && changedElsewhere;
  const action = { type: 'arrange-tournament' as const, tournamentId: event.id, command: { op: 'pair' as const, matchId: match.id, ...Object.fromEntries(changed.map(side => [side, draft[side]])), exchange: exchange && swappable } };
  const key = JSON.stringify(action), preview = useMemo(() => changed.length ? previewArrangement(state, action) : undefined, [key, state]);
  const apply = (value: Parameters<typeof run>[0], message: string) => void run({ ...value, expectedConfigVersion: version }, message).then(failed => { setError(failed); if (!failed) setDraft({}); });
  if (!editable) return <p className="tc-hint">这一场已载入或已有赛果，双方保持不变。需要更换时，请先撤销赛果。</p>;
  return <div className="tc-form">
    {stale && <StaleNote reload={() => setDraft({})} />}
    <fieldset disabled={!desk.canEdit || desk.busy || stale}>
      {(['blue', 'red'] as const).map(side => <div key={side} data-wide><EntrySelect desk={desk} match={match} label={side === 'blue' ? '蓝方' : '红方'} value={draft[side] !== undefined ? draft[side]! : current(side)} onChange={value => { const next = { ...draft, [side]: value }; if (same(value, current(side))) delete next[side]; setDraft(next); setError(undefined); }} />
        {(draft[side] !== undefined ? !draft[side] : !current(side)) && <small className="tc-hint">现在是{sideText(match, side, desk)}</small>}</div>)}
      {changed.length > 0 && <>
        {swappable && <label className="tc-check"><input type="checkbox" checked={exchange} onChange={e => setExchange(e.target.checked)} />与原场次互换</label>}
        {swiss && <p className="tc-hint">应用后，本轮其余对阵会保持现在的安排，不再自动配对。</p>}
        <Impact desk={desk} preview={preview} />
        <div className="tc-actions"><button type="button" className="button small primary" disabled={!!preview?.error} onClick={() => apply(action, '对阵已更新')}>应用对阵</button><button type="button" className="button small" onClick={() => { setDraft({}); setError(undefined); }}>放弃修改</button></div>
      </>}
      <ErrorNote text={error} />
      {!changed.length && <div className="tc-actions">
        <button type="button" className="button small" disabled={match.status !== 'scheduled'} onClick={() => apply({ type: 'reschedule-tournament-match', matchId: match.id, scheduledAt: match.scheduledAt, format: match.format, swapSides: true }, '蓝红方已交换')}><ArrowLeftRight size={14} />交换蓝红方</button>
        {manual && <button type="button" className="button small" onClick={() => apply({ type: 'arrange-tournament', tournamentId: event.id, command: { op: 'restore', matchIds: [match.id] } }, '已恢复自动对阵')}>{swiss ? '恢复本轮自动配对' : '恢复自动对阵'}</button>}
        {meta.stage === 'extra' && <button type="button" className="button small danger" onClick={() => apply({ type: 'arrange-tournament', tournamentId: event.id, command: { op: 'remove-match', matchId: match.id } }, '加赛已删除')}>删除这场加赛</button>}
      </div>}
    </fieldset>
  </div>;
}
