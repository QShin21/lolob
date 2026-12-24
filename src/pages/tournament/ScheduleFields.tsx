import { Plus, X } from 'lucide-react';
import type { BestOf, TournamentSchedule } from '../../../shared/tournament-types';
import { tournamentBestOf } from '../../../shared/tournament-edit';

/** Daily window, stages and reserved time. Shared by the wizard and the rescheduling dialog. */
export function ScheduleFields({ value, onChange, used = tournamentBestOf }: { value: TournamentSchedule; onChange: (value: TournamentSchedule) => void; used?: readonly BestOf[] }) {
  const set = (patch: Partial<TournamentSchedule>) => onChange({ ...value, ...patch });
  return <>
    <div className="tc-window field"><span>每日时段</span><div><input type="time" aria-label="每日开始" value={value.dayStart} onChange={e => set({ dayStart: e.target.value })} /><i>至</i><input type="time" aria-label="每日结束" value={value.dayEnd} onChange={e => set({ dayEnd: e.target.value })} />{value.dayEnd <= value.dayStart && value.dayEnd && <small>次日</small>}</div></div>
    <div className="tc-venues field"><span>直播台</span><div>
      {value.venues.map((venue, i) => <span key={i}><input aria-label={`直播台 ${i + 1}`} maxLength={80} value={venue} onChange={e => set({ venues: value.venues.map((v, j) => j === i ? e.target.value : v) })} />
        {value.venues.length > 1 && <button type="button" className="icon-button" aria-label={`移除直播台 ${venue}`} onClick={() => set({ venues: value.venues.filter((_, j) => j !== i) })}><X size={14} /></button>}</span>)}
      {value.venues.length < 8 && <button type="button" className="button small" onClick={() => { let n = value.venues.length + 1; while (value.venues.includes(`直播台 ${n}`)) n++; set({ venues: [...value.venues, `直播台 ${n}`] }); }}><Plus size={14} />添加直播台</button>}
    </div></div>
    <details className="tc-fold tc-minutes"><summary><strong>预留时间与休息</strong><small>{used.map(f => `${f} ${value.minutes[f]} 分钟`).join('，')}，休息 {value.restMinutes} 分钟</small></summary>
      <div>{used.map(f => <label className="field" key={f}><span>{f} 预留（分钟）</span><input type="number" min={10} max={1440} value={value.minutes[f] || ''} onChange={e => set({ minutes: { ...value.minutes, [f]: Number(e.target.value) } })} /></label>)}
        <label className="field"><span>同队至少休息（分钟）</span><input type="number" min={0} max={1440} value={value.restMinutes} onChange={e => set({ restMinutes: Number(e.target.value) })} /></label></div>
    </details>
  </>;
}
