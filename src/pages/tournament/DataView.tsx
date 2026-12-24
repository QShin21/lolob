import { useMemo, useState } from 'react';
import type { tournamentReport } from '../../../shared/tournament-report';
import { CountTabs } from '../ManagementEditors';
import { dateText, ErrorNote, type Desk } from './common';
import './tournament-data.css';

const sourceNames = { live: '终局原始数据', eog: '客户端结算', details: '比赛详情', timeline: '比赛时间线' } as const;
type View = 'players' | 'archive' | 'edits' | 'assets';
/** The two operations below need programme control, and so does taking them back. */
const directOps = new Set(['replace-team', 'withdraw-team', 'reinstate-team', 'points', 'remove-points', 'rank', 'clear-rank']);

export function DataView({ desk, data }: { desk: Desk; data: ReturnType<typeof tournamentReport> }) {
  const { state, event, canEdit, canDirect, busy, run, teamName } = desk, [view, setView] = useState<View>('players'), [error, setError] = useState<string>(), [undoing, setUndoing] = useState<string>();
  const history = useMemo(() => [
    ...(event.edits ?? []).map(e => ({ id: e.id, at: e.at, actor: e.actor, text: e.summary, reason: e.reason, op: e.op as string })),
    ...event.history.map((h, i) => ({ id: `result-${i}`, at: h.at, actor: '', text: `${h.label || data.matches.find(m => m.id === h.matchId)?.title || '已删除的场次'}：${h.before && h.before[0] + h.before[1] > 0 ? h.before.join(':') : '未赛'} → ${h.cleared ? '已撤销' : h.after.join(':')}`, reason: h.reason, op: 'result' })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)), [event]);
  const undoable = event.undo && event.edits?.find(e => e.id === event.undo!.editId), mayUndo = undoable && (directOps.has(undoable.op) ? canDirect : canEdit);
  return <div className="tc-data">
    <CountTabs items={[{ id: 'players', label: '选手统计' }, { id: 'archive', label: '逐局档案', count: data.results.length }, { id: 'edits', label: '调整记录', count: history.length }, { id: 'assets', label: '赛事素材', count: data.assets.length }]} value={view} onChange={id => { setView(id); setError(undefined); }} label="数据与归档" />
    <div className="tournament-view domain-scroll" data-view={view}><ErrorNote text={error} />
      {view === 'edits' && <><ol className="tc-edits">{history.map(h => <li key={h.id}><time dateTime={h.at}>{dateText(h.at)}</time><div><strong>{h.text}</strong><small>{[h.actor, h.reason].filter(Boolean).join(' · ')}</small></div>
        {h.id === undoable?.id && (undoing !== h.id ? <button type="button" className="button small" disabled={!mayUndo || busy} onClick={() => setUndoing(h.id)}>撤销这次改动</button>
          : <div className="tc-actions"><span className="tc-hint">相关对阵会回到改动前。</span><button type="button" className="button small primary" disabled={!mayUndo || busy} onClick={() => void run({ type: 'arrange-tournament', tournamentId: event.id, command: { op: 'undo' } }, '已撤销这次改动').then(failed => { setError(failed); setUndoing(undefined); })}>确认撤销</button><button type="button" className="button small" onClick={() => setUndoing(undefined)}>取消</button></div>)}</li>)}</ol>
        {!history.length && <div className="domain-empty">还没有人工调整。改动对阵、分组、赛果后，会在这里留下记录。</div>}</>}
      {view === 'players' && <><p className="tournament-muted">根据逐局归档累计。括号内是有这项数据的局数，缺失的数据留空。</p>
        {data.players.length > 0 && <div className="tournament-table-scroll"><table><thead><tr>{['选手 / 战队', '局数', '胜局', '击杀 / 死亡 / 助攻', '场均补刀', '场均金币', '场均英雄伤害', '场均视野'].map((h, i) => <th key={h} className={i ? 'num' : undefined}>{h}</th>)}</tr></thead>
          <tbody>{data.players.map(p => <tr key={p.id}><td>{p.name}<small>{teamName(p.teamId)}</small></td><td className="num">{p.games}</td><td className="num">{p.wins}</td><td className="num">{p.scoreGames ? `${p.kills} / ${p.deaths} / ${p.assists} (${p.scoreGames})` : '—'}</td>{([[p.cs, p.scoreGames], [p.gold, p.goldGames], [p.damage, p.damageGames], [p.vision, p.visionGames]] as const).map(([total, count], i) => <td key={i} className="num">{count ? `${Math.round(total / count)} (${count})` : '—'}</td>)}</tr>)}</tbody></table></div>}
        {!data.players.length && <div className="domain-empty">完成第一局归档后，这里会汇总选手表现。</div>}</>}
      {view === 'archive' && <><p className="tournament-muted">每局结束后自动归档，并在后台补齐客户端数据。客户端保持连接时可以重试缺失的项目。</p>
        {data.results.map(r => <details key={r.id} className="tournament-archive"><summary><strong>{r.match.title} · 第 {r.game} 局</strong><span>{r.winnerTeamId ? `${teamName(r.winnerTeamId)} 获胜` : '胜方待确认'} · {r.terminalSampleComplete ? '终局统计齐全' : '终局统计含缺失'}</span></summary>
          <p>对局 ID：{r.sourceGameId ?? '尚未取得'} · {r.snapshot.players.length} 名选手 · {r.snapshot.events.length} 个事件 · {r.snapshot.economy.length} 个经济采样点</p>
          <div className="tournament-source-grid">{Object.entries(sourceNames).map(([key, label]) => { const source = r.archive?.sources[key as keyof typeof sourceNames]; return <div key={key} data-status={source?.status ?? 'pending'}><strong>{label}</strong><span>{source?.status === 'saved' ? '已保存' : source?.status === 'unavailable' ? '未取得 · 可重试' : key === 'live' ? '原始响应未取得 · 快照已保留' : !r.sourceGameId ? '等待对局 ID' : '等待采集'}</span>{source?.detail && <small>{source.detail}</small>}</div>; })}</div>
          <div className="domain-actions"><a className="button small" href={`/api/game-archives/${r.id}`}>下载此局完整数据</a><button type="button" className="button small" disabled={!canEdit || busy || !r.sourceGameId} onClick={() => void run({ type: 'retry-game-archive', resultId: r.id }, '已加入后台补采队列').then(setError)}>重试缺失数据</button></div>
          <details><summary>查看十人快照、BP 与事件</summary><pre>{JSON.stringify({ players: r.snapshot.players, draft: r.draft, stats: r.snapshot.stats, events: r.snapshot.events }, null, 2)}</pre></details></details>)}
        {!data.results.length && <div className="domain-empty">载入对阵并打完一局后，单局数据会自动归入本届赛事。</div>}
        {data.invalidAttempts.length > 0 && <details className="tournament-archive"><summary>作废与重赛记录 · {data.invalidAttempts.length}</summary>{data.invalidAttempts.map((a, i) => <p key={i}>{a.result?.match.title} · 第 {a.result?.game} 局 · {a.reason} {a.result && <a className="button small" href={`/api/game-archives/${a.result.id}`}>下载作废局数据</a>}</p>)}</details>}</>}
      {view === 'assets' && <><p className="tournament-muted">参赛战队的队标与选手照片自动归集。勾选其他图片后，导出整届资料时会一并带上。</p>
        <div className="tournament-assets">{state.assets.map(a => { const used = data.assets.some(asset => asset.id === a.id), linked = event.assetIds.includes(a.id); return <label key={a.id} className="tournament-asset"><img src={a.url} alt={a.name} /><span><input type="checkbox" checked={used} disabled={!canEdit || busy || used && !linked} onChange={e => void run({ type: 'update-tournament', tournamentId: event.id, assetIds: e.target.checked ? [...event.assetIds, a.id] : event.assetIds.filter(id => id !== a.id) }, '赛事素材已更新').then(setError)} />{a.name}</span><small>{linked ? '赛事关联素材' : used ? '战队 / 选手资料' : '可关联'}</small></label>; })}</div>
        {!state.assets.length && <div className="domain-empty">在“图片素材”上传队标、选手照片或赛事图片后，可以在这里关联。</div>}</>}
    </div>
  </div>;
}
