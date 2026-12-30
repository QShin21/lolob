import { useEffect, useState } from 'react';
import type { BroadcastState, Champion, GameResult } from '../../shared/types';
import { archiveDamage, archiveFearless, archiveGraphicLabels, archiveGraphicModes, archiveItemEvents, archiveItemParticipants, archiveMetrics, archiveRoles, archiveSeries, archiveWinner, graphicArchives, type ArchiveGraphicMode, type FearlessPick } from '../../shared/archive-graphics';
import { frozenGameState } from '../../shared/game-results';
import { api, championFor, time } from '../lib';
import { EconomyChart } from './EconomyChart';
import { dataDragonItemImage, useItemCatalog, type ItemAssets } from './useItemCatalog';
import './archive-graphics.css';
import { StyleText, StyleTextProvider } from './StyleText';
import { useStylePack, stylePackAppearance } from './useStylePack';
import { mergeAppearance, type StyleTextContext } from '../../shared/style-appearance';

const numeric = (n: number | null | undefined) => n == null ? '—' : Math.round(n).toLocaleString('en-US');
const team = (r: GameResult, id: string) => r.teams.find(t => t.id === id);
function Hero({ id, champions, label, context }: { id: string; champions: Champion[]; label?: string; context?: StyleTextContext }) {
  const c = championFor(champions, id);
  return <span className="ag-hero" title={label || c?.name || id}>{c ? <img src={c.image} alt={c.name}/> : <span>{id || '—'}</span>}{label && <small className="ag-fearless-lane"><StyleText target="fearlessLane" context={context}>{label}</StyleText></small>}{context && <small className="ag-fearless-champion"><StyleText target="fearlessChampion" context={{...context,championName:c?.name??id}}/></small>}</span>;
}
export interface ArchiveGraphicsProps { state: BroadcastState; champions: Champion[]; resultId: string; mode: ArchiveGraphicMode; timeline?: unknown; details?: unknown; page?: number }
export function ArchiveGraphics({ state, champions, resultId, mode, timeline, details, page = 1 }: ArchiveGraphicsProps) {
  const {pack} = useStylePack(state.overlay.stylePack,'postgame'), appearance = stylePackAppearance(pack,'postgame',state.overlay.accent);
  const result = graphicArchives(state).find(r => r.id === resultId);
  if (!result) return <section className="archive-graphic"><div className="ag-empty"><h1>等待有效比赛存档</h1><p>在工作台选择已保存的对局，生成此图形的浏览器来源链接。</p></div></section>;
  const series = archiveSeries(state, result), winning = archiveWinner(result), blue = team(result, result.blueTeamId), red = team(result, result.redTeamId);
  const wins = (id: string) => series.filter(r => archiveWinner(r) === id).length;
  return <StyleTextProvider value={{state:frozenGameState(state,result),appearance:mergeAppearance(pack.appearance,pack.scenes.postgame.appearance)}}><div className="broadcast-container cast-container archive-stage" data-style-pack={pack.id} data-pack-elements={appearance.elements} style={appearance.style}><div className="cast-canvas"><section className={`archive-graphic ag-mode-${mode}`} aria-label={archiveGraphicLabels[mode]}>
    <header className="ag-header"><div><small>{result.match.title}</small><h1>{archiveGraphicLabels[mode]}</h1><p>{result.match.subtitle || result.match.format} · GAME {result.game}</p></div><div className="ag-match"><strong className="blue">{blue?.tag || blue?.name || result.blueTeamId}</strong><b>{wins(result.blueTeamId)} <i>:</i> {wins(result.redTeamId)}</b><strong className="red">{red?.tag || red?.name || result.redTeamId}</strong><small>{['series', 'fearless', 'fearless-tree'].includes(mode) ? `截至第 ${result.game} 局 · ${series.filter(r => !archiveWinner(r)).length} 局胜负待确认` : `${time(result.snapshot.duration)} · ${winning ? `${team(result, winning)?.tag || winning} 获胜` : '胜方待确认'}`}</small></div></header>
    <main className="ag-body">
      {mode === 'team' && <div className="ag-metrics">{archiveMetrics(state, result).map(row => { const total = (row.blue ?? 0) + (row.red ?? 0); return <article key={row.id}><div><b className="blue">{numeric(row.blue)}</b><span>{row.label}</span><b className="red">{numeric(row.red)}</b></div><div className="ag-comparison" data-available={row.blue !== null && row.red !== null}>{row.blue !== null && row.red !== null && <><i className="blue" style={{ flexGrow: total ? row.blue / total : .5 }}/><i className="red" style={{ flexGrow: total ? row.red / total : .5 }}/></>}</div></article>; })}</div>}
      {mode === 'damage' && <div className="ag-damage-list">{(() => { const rows = archiveDamage(result), max = Math.max(1, ...rows.map(r => r.damage ?? 0)); return rows.map(({ player, damage, composition }) => { const total = composition ? composition.physical + composition.magic + composition.true : 0; return <article className={player.team} key={player.id}><Hero id={player.championId} champions={champions}/><div className="ag-damage-name"><strong><StyleText target="reportName" context={{player}}>{player.name}</StyleText></strong><small className="ag-champion-text"><StyleText target="reportChampion" context={{player}}/></small><small>{player.role || '分路待确认'}</small></div><div className="ag-damage-track"><div className="ag-damage-fill" style={{ width: `${(damage ?? 0) / max * 100}%` }}>{composition ? (['physical', 'magic', 'true'] as const).map(k => <i key={k} className={k} style={{ width: `${total ? composition[k] / total * 100 : 0}%` }}/>) : <i className={player.team} style={{ width: '100%' }}/>}</div></div><b>{numeric(damage)}</b><small className="ag-damage-types">{composition ? `物理 ${numeric(composition.physical)} · 魔法 ${numeric(composition.magic)} · 真实 ${numeric(composition.true)}` : '伤害类型未采集'}</small></article>; }); })()}</div>}
      {mode === 'gold' && <div className="ag-gold"><div className="ag-gold-values">{(['blue', 'red'] as const).map(side => <div className={side} key={side}><span>{team(result, result[`${side}TeamId`])?.tag || side} 最后有效金币</span><b>{numeric(result.snapshot.economy.at(-1)?.[side])}</b></div>)}</div><EconomyChart state={frozenGameState(state, result)}/></div>}
      {mode === 'series' && <SeriesGraphic result={result} games={series} page={page}/>}
      {(mode === 'fearless' || mode === 'fearless-tree') && <FearlessGraphic state={state} result={result} champions={champions} tree={mode === 'fearless-tree'} page={page}/>}
      {mode === 'items' && <ItemTimeline result={result} timeline={timeline} details={details} champions={champions} page={page}/>}
    </main>
    <footer className="ag-footer"><span>{result.match.format} · 存档数据</span><span>{mode === 'gold' ? '蓝色为蓝方领先，红色为红方领先 · 采样中断处留空' : '— 表示未采集或尚未确认'}</span><strong>GUANLAN</strong></footer>
  </section></div></div></StyleTextProvider>;
}
function SeriesGraphic({ result, games, page }: { result: GameResult; games: GameResult[]; page: number }) {
  const pages = Math.max(1, Math.ceil(games.length / 7)), start = (Math.min(pages, Math.max(1, page)) - 1) * 7;
  return <div className="ag-series"><div className="ag-series-heading"><span>局号</span><span>{team(result, result.blueTeamId)?.name || result.blueTeamId}</span><span>比赛时长</span><span>{team(result, result.redTeamId)?.name || result.redTeamId}</span></div>{games.slice(start, start + 7).map(r => { const winner = archiveWinner(r); return <article key={r.id}><b>GAME {r.game}</b><strong className={winner === result.blueTeamId ? 'is-winner blue' : ''}>{winner ? winner === result.blueTeamId ? '胜' : '负' : '待确认'}<small>{r.blueTeamId === result.blueTeamId ? '蓝方' : '红方'}</small></strong><time>{time(r.snapshot.duration)}</time><strong className={winner === result.redTeamId ? 'is-winner red' : ''}>{winner ? winner === result.redTeamId ? '胜' : '负' : '待确认'}<small>{r.blueTeamId === result.redTeamId ? '蓝方' : '红方'}</small></strong></article>; })}{pages > 1 && <p className="ag-page">{Math.min(pages, Math.max(1, page))} / {pages} 页</p>}</div>;
}
function FearlessGraphic({ state, result, champions, tree, page }: { state: BroadcastState; result: GameResult; champions: Champion[]; tree: boolean; page: number }) {
  const model = archiveFearless(state, result), games = [...new Set(model.history.map(p => p.game))].sort((a, b) => a - b), pages = Math.max(1, Math.ceil(games.length / 7)), displayed = games.slice((Math.min(pages, Math.max(1, page)) - 1) * 7, Math.min(pages, Math.max(1, page)) * 7);
  const labels = (p: FearlessPick) => tree ? p.role === '未确认分路' ? '?' : p.role : `G${p.game}`;
  return <div className="ag-fearless"><p className="ag-rules">{tree ? '系列赛英雄选用历史 · 按战队身份跟随换边' : model.reason}</p>{!model.history.length ? <div className="ag-empty">尚无已确认的选用历史</div> : tree ? <div className="ag-tree" style={{ gridTemplateColumns: `7cqw repeat(${Math.max(1, displayed.length)},minmax(0,1fr))` }}><div>战队 / 局号</div>{displayed.map(g => <h3 key={g}>GAME {g}</h3>)}{[result.blueTeamId, result.redTeamId].map(id => <div className="ag-tree-row" key={id}><strong>{team(result, id)?.tag || id}</strong>{displayed.map(g => <div className="ag-tree-node" key={g}>{model.history.filter(p => p.game === g && p.teamId === id).map((p, i) => <Hero key={`${p.championId}-${i}`} id={p.championId} champions={champions} label={labels(p)} context={{player:undefined,team:team(result,p.teamId),lane:p.role,game:p.game}}/>)}</div>)}</div>)}</div> : <div className="ag-fearless-lanes"><div className="ag-lane-head"><span>曾用分路</span><strong>{team(result, result.blueTeamId)?.tag}</strong><strong>{team(result, result.redTeamId)?.tag}</strong></div>{archiveRoles.map(role => <article key={role} className={model.history.filter(p => p.role === role && displayed.includes(p.game)).length > 24 ? "ag-lane-dense" : ""}><b className="ag-fearless-lane"><StyleText target="fearlessLane" context={{player:undefined,lane:role}}>{role}</StyleText></b>{[result.blueTeamId, result.redTeamId].map(id => { const rows = model.history.filter(p => p.role === role && p.teamId === id && displayed.includes(p.game)); return <div key={id}>{rows.map((p, i) => <span key={`${p.championId}-${i}`} className={model.active ? 'ag-restricted' : ''}><Hero id={p.championId} champions={champions} label={labels(p)} context={{player:undefined,team:team(result,p.teamId),lane:p.role,game:p.game}}/>{model.active && <em>{model.scope === 'all' ? '双方禁选' : '本队禁选'}</em>}</span>)}{!rows.length && <small>—</small>}</div>; })}</article>)}</div>}{pages > 1 && <p className="ag-page">历史第 {Math.min(pages, Math.max(1, page))} / {pages} 页 · 全部历史仍参与限制</p>}</div>;
}
function ArchiveItem({ id, items, version }: { id: number; items: ItemAssets; version: string }) {
  const item = items[id], image = item?.image || dataDragonItemImage(version, id);
  return <span className="ag-item-asset">{image && <img src={image} alt="" onError={e => { e.currentTarget.style.visibility = 'hidden'; }}/>}<span>{id ? item?.name || `装备 #${id}` : '无物品'}</span></span>;
}
function ItemTimeline({ result, timeline, details, champions, page }: { result: GameResult; timeline?: unknown; details?: unknown; champions: Champion[]; page: number }) {
  const { items, version } = useItemCatalog(champions), participants = archiveItemParticipants(details, result, champions);
  const events = archiveItemEvents(timeline, result), pages = Math.max(1, Math.ceil((events?.length ?? 0) / 16)), current = Math.min(pages, Math.max(1, page));
  if (!events?.length) return <div className="ag-empty"><h2>{events === null ? '装备时间线尚未采集' : '存档内没有可展示的装备事件'}</h2><p>等待本局原始 timeline 中带有时间戳的购买、出售、销毁或撤销记录。</p></div>;
  return <div className="ag-items"><p>原始装备事件 · 未匹配身份或装备资料时保留编号 · 第 {current} / {pages} 页</p><div>{events.slice((current - 1) * 16, current * 16).map((e, i) => { const participant = participants[e.participantId]; return <article key={i}><time>{time(e.time)}</time><strong className="ag-item-player">{participant?.championId && <Hero id={participant.championId} champions={champions}/>}<span>{participant?.name || `参赛者 #${e.participantId}`}</span></strong><span>{{ ITEM_PURCHASED: '购买', ITEM_SOLD: '出售', ITEM_DESTROYED: '消耗 / 销毁', ITEM_UNDO: '撤销交易' }[e.type]}</span><b>{e.type === 'ITEM_UNDO' ? <><ArchiveItem id={e.beforeId!} items={items} version={version}/><i>→</i><ArchiveItem id={e.afterId!} items={items} version={version}/></> : <ArchiveItem id={e.itemId!} items={items} version={version}/>}</b></article>; })}</div></div>;
}
/** Route wrapper: /overlay/archive?result=<saved-id>&mode=<mode>&page=1 */
export function ArchiveGraphicsOutput({ state, champions }: { state: BroadcastState; champions: Champion[] }) {
  const params = new URLSearchParams(location.search), resultId = params.get('result') || '', mode = archiveGraphicModes.includes(params.get('mode') as ArchiveGraphicMode) ? params.get('mode') as ArchiveGraphicMode : 'team';
  const page = Math.max(1, Math.floor(Number(params.get('page')) || 1)), [raw, setRaw] = useState<{ timeline?: { payload?: unknown }; details?: { payload?: unknown } }>();
  useEffect(() => { let live = true; setRaw(undefined); if (mode === 'items' && resultId) void api<{ raw?: typeof raw }>(`/api/game-archives/${encodeURIComponent(resultId)}`).then(data => { if (live) setRaw(data.raw); }).catch(() => {}); return () => { live = false; }; }, [mode, resultId]);
  return <div className="archive-output"><ArchiveGraphics state={state} champions={champions} resultId={resultId} mode={mode} timeline={raw?.timeline?.payload} details={raw?.details?.payload} page={page}/></div>;
}
export function archiveGraphicsUrl(resultId: string, mode: ArchiveGraphicMode, page = 1) {
  const url = new URL('/overlay/archive', location.origin), token = new URLSearchParams(location.search).get('token') || sessionStorage.getItem('riftcast-control-token');
  url.searchParams.set('result', resultId); url.searchParams.set('mode', mode); if (page > 1) url.searchParams.set('page', String(page)); if (token) url.searchParams.set('token', token); return url.href;
}
export function ArchiveGraphicsLinks({ state }: { state: BroadcastState }) {
  const results = graphicArchives(state), [selected, setSelected] = useState(''), [mode, setMode] = useState<ArchiveGraphicMode>('team'), [page, setPage] = useState(1), [message, setMessage] = useState('');
  const resultId = results.some(r => r.id === selected) ? selected : results[0]?.id || '', url = resultId ? archiveGraphicsUrl(resultId, mode, page) : '';
  return <section className="panel archive-graphics-links">
    <header><h2>归档图形浏览器来源</h2><p>选择已保存的对局，复制链接添加到自定义浏览器图层或 OBS。</p></header>
    <div className="archive-graphics-fields">
      <label className="field"><span>比赛存档</span><select aria-label="图形比赛存档" value={resultId} disabled={!results.length} onChange={e => { setSelected(e.target.value); setPage(1); }}>{!results.length && <option value="">尚无比赛存档</option>}{results.map(r => <option key={r.id} value={r.id}>{r.match.title} · 第 {r.game} 局 · {time(r.snapshot.duration)}</option>)}</select></label>
      <label className="field"><span>图形模式</span><select aria-label="归档图形模式" value={mode} onChange={e => { setMode(e.target.value as ArchiveGraphicMode); setPage(1); }}>{archiveGraphicModes.map(m => <option key={m} value={m}>{archiveGraphicLabels[m]}</option>)}</select></label>
      {['series', 'fearless', 'fearless-tree', 'items'].includes(mode) && <label className="field"><span>历史页码</span><input type="number" aria-label="归档图形页码" min={1} max={100} value={page} onChange={e => setPage(Math.max(1, Math.min(100, Number(e.target.value) || 1)))}/></label>}
    </div>
    <div className="archive-graphics-link">
      <input aria-label="归档图形链接" readOnly value={url} placeholder="保存首局结果后生成链接" onFocus={e => e.target.select()}/>
      <button className="button primary" disabled={!url} onClick={() => { void navigator.clipboard.writeText(url).then(() => setMessage('链接已复制'), () => setMessage('复制失败，可从左侧链接框手动复制')); }}>复制图形链接</button>
      {url && <a className="button" href={url} target="_blank" rel="noreferrer">打开预览</a>}
    </div>
    <small role="status">{message || (!resultId ? '保存首局结果后，可生成归档图形。' : '链接固定对局身份；图形随该存档的补采和修订更新。')}</small>
  </section>;
}
