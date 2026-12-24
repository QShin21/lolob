import { useMemo, useState } from 'react';
import type { TournamentSchedule } from '../../../shared/tournament-types';
import { scheduleOpen } from '../../../shared/tournament-edit';
import { defaultSchedule, planSchedule, validateSchedule } from '../../../shared/tournament-schedule';
import { dateText, dayText, matchNumber, sideText, Dialog, ErrorNote, localDate, StaleNote, timeText, useBaseVersion, type Desk } from './common';
import { ScheduleFields } from './ScheduleFields';

export function ReflowDialog({ desk, close }: { desk: Desk; close: () => void }) {
  const { state, event, matches, locked } = desk, open = useMemo(() => matches.filter(m => scheduleOpen(m, locked)), [matches, locked]);
  const [from, setFrom] = useState(() => { const first = Math.min(...open.map(m => Date.parse(m.scheduledAt))); return localDate(Math.max(first, Math.ceil(desk.now / 300000) * 300000)); });
  const [schedule, setSchedule] = useState<TournamentSchedule>(() => structuredClone(event.config.schedule ?? { ...defaultSchedule(-new Date().getTimezoneOffset()), venues: [...new Set(matches.map(m => m.tournament!.venue).filter((v): v is string => !!v))].slice(0, 8).concat('主舞台').slice(0, Math.max(1, new Set(matches.map(m => m.tournament!.venue).filter(Boolean)).size)) }));
  const [error, setError] = useState<string>(), { version, stale } = useBaseVersion(state.production?.configVersion, true);
  const plan = useMemo(() => {
    try {
      validateSchedule(schedule);
      const start = new Date(from); if (!Number.isFinite(start.getTime())) throw new Error('请填写开始时间。');
      const value = planSchedule(event, matches, { from: start.toISOString(), matchIds: new Set(open.map(m => m.id)), schedule });
      const before = new Map(matches.map(m => [m.id, m]));
      const moved = value.slots.filter(s => Date.parse(s.scheduledAt) !== Date.parse(before.get(s.matchId)!.scheduledAt) || s.venue !== (before.get(s.matchId)!.tournament!.venue ?? '')).map(s => ({ slot: s, match: before.get(s.matchId)! }));
      return { value, moved, late: value.slots.filter(s => s.late).length };
    } catch (e) { return { error: e instanceof Error ? e.message : '无法排出赛程。' }; }
  }, [schedule, from, event, matches, open]);
  async function apply() {
    const failed = await desk.run({ type: 'update-tournament', tournamentId: event.id, expectedConfigVersion: version, reflow: { from: new Date(from).toISOString(), matchIds: open.map(m => m.id), schedule } }, '新赛程已应用');
    if (failed) setError(failed); else close();
  }
  return <Dialog title="重排未赛场次" wide onClose={close}>
    <div className="tc-dialog-body">
      {stale && <StaleNote reload={close} />}
      <p className="tc-hint">重新安排 {open.length} 场未赛的比赛。时间和直播台都会重新计算，已载入和已有赛果的场次保持不变。</p>
      <fieldset disabled={desk.busy || stale}>
        <label className="field"><span>从这个时间开始</span><input type="datetime-local" value={from} onChange={e => setFrom(e.target.value)} /></label>
        <ScheduleFields value={schedule} onChange={setSchedule} />
      </fieldset>
      {plan.value ? <div className="tc-plan" aria-live="polite">
        <strong>{plan.value.days.length} 天，{plan.value.days.length ? `${dateText(plan.value.days.at(-1)!.last)} 结束。` : ''}{plan.moved.length} 场的时间或直播台会改变。</strong>
        {plan.late > 0 && <p className="tc-note" data-tone="warn">{plan.late} 场预计在当日时段之后结束。</p>}
        <ul>{plan.value.days.map(d => <li key={d.date}><span>{dayText(d.date)}</span><b>{d.matches} 场</b><small>{timeText(d.first)} – {timeText(d.last)}</small></li>)}</ul>
        {plan.moved.length > 0 && <details><summary>查看会改变的场次</summary><ul>{plan.moved.slice(0, 200).map(({ slot, match }) => <li key={match.id}><span>{matchNumber(match)} · {sideText(match, 'blue', desk)} 对 {sideText(match, 'red', desk)}<small>原为 {[dateText(match.scheduledAt), match.tournament!.venue].filter(Boolean).join(' · ')}</small></span><b>{dateText(slot.scheduledAt)}</b><small>{slot.venue}</small></li>)}</ul>{plan.moved.length > 200 && <small>另有 {plan.moved.length - 200} 场</small>}</details>}
      </div> : <ErrorNote text={plan.error} />}
      <ErrorNote text={error} />
    </div>
    <footer><button type="button" className="button" onClick={close}>取消</button><button type="button" className="button primary" disabled={!plan.value || !plan.moved.length || desk.busy || stale} onClick={() => void apply()}>{desk.busy ? '正在保存…' : '应用新赛程'}</button></footer>
  </Dialog>;
}
