import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Match } from '../../../shared/types';
import type { Standing } from '../../../shared/tournament-types';
import { bracketLayout, bracketPath, bracketSize as size, inBracket } from '../../../shared/tournament-bracket';
import { takesPlace, tournamentFocus } from '../../../shared/tournament-focus';
import { tournamentStandings } from '../../../shared/tournaments';
import { dateText, hasScore, matchNumber, matchPhase, roundText, sideText, winnerSide, type Desk } from './common';

export function BracketView({ desk, selected }: { desk: Desk; selected?: string }) {
  const { event, matches } = desk, extras = matches.filter(m => m.tournament!.stage === 'extra');
  return <div className="tc-draw domain-scroll" key={event.id}>
    {event.groups.map((g, i) => <section key={g.id} className="tc-group"><h3>{g.id} 组<small>前 {event.config.advancePerGroup} 名晋级</small></h3>
      <div className="tc-league"><Standings desk={desk} group={g.id} cut={event.config.advancePerGroup} rules={i === event.groups.length - 1} /><Matrix desk={desk} selected={selected} rows={matches.filter(m => m.tournament!.group === g.id)} group={g.id} /></div></section>)}
    {event.config.format === 'round-robin' && <section className="tc-group"><div className="tc-league"><Standings desk={desk} rules /><Matrix desk={desk} selected={selected} rows={matches.filter(m => m.tournament!.stage === 'league' || m.tournament!.extra?.counts)} /></div></section>}
    {event.config.format === 'swiss' && <><Swiss desk={desk} selected={selected} /><section className="tc-group"><h3>积分排名</h3><Standings desk={desk} rules /></section></>}
    {matches.some(inBracket) && <Bracket desk={desk} selected={selected} titled={event.groups.length > 0} />}
    {extras.length > 0 && <section className="tc-group"><h3>加赛</h3><div className="tc-extras">{extras.map(m => <Card key={m.id} desk={desk} match={m} selected={selected === m.id} />)}</div></section>}
  </div>;
}

function Card({ desk, match: m, selected, dim, style }: { desk: Desk; match: Match; selected: boolean; dim?: boolean; style?: React.CSSProperties }) {
  const winner = winnerSide(m), { phase, text } = matchPhase(desk.state, m);
  return <button type="button" className="tc-card" data-phase={phase} data-match-id={m.id} data-state={m.tournament!.state} data-dim={dim || undefined} aria-pressed={selected} style={style} onClick={() => desk.open(m.id)}
    aria-label={`${matchNumber(m)}，${sideText(m, 'blue', desk)} 对 ${sideText(m, 'red', desk)}，${text}`}>
    <i title={`${matchNumber(m)} · ${text}`}>{m.tournament!.order + 1}</i>
    {(['blue', 'red'] as const).map(side => <span key={side} data-won={winner === side || undefined} data-lost={winner && winner !== side || undefined} data-pending={!m[`${side}TeamId`] || undefined}><strong title={sideText(m, side, desk)}>{sideText(m, side, desk)}</strong><b>{hasScore(m) ? m[`${side}Score`] : ''}</b></span>)}
  </button>;
}

function Bracket({ desk, selected, titled }: { desk: Desk; selected?: string; titled: boolean }) {
  const { matches, event } = desk, view = useRef<HTMLDivElement>(null), drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean }>(undefined);
  const layout = useMemo(() => bracketLayout(matches), [matches]), byId = new Map(matches.map(m => [m.id, m]));
  const [fit, setFit] = useState(false), [scale, setScale] = useState(1);
  const path = useMemo(() => selected && layout.nodes.some(n => n.matchId === selected) ? bracketPath(layout, selected) : undefined, [layout, selected]);
  useLayoutEffect(() => {
    if (!fit) { setScale(1); return; }
    const measure = () => { const width = view.current?.clientWidth; if (width) setScale(Math.min(1, Math.max(.35, (width - 32) / layout.width))); };
    measure(); const observer = new ResizeObserver(measure); observer.observe(view.current!); return () => observer.disconnect();
  }, [fit, layout.width]);
  // Start where work remains, with one finished round still visible on the left.
  useEffect(() => {
    const focus = tournamentFocus(desk.state, matches), target = layout.nodes.find(n => n.matchId === (selected ?? focus.current[0]?.id ?? focus.next[0]?.id ?? layout.nodes.at(-1)?.matchId));
    const box = view.current; if (!box || !target) return;
    box.scrollLeft = Math.max(0, target.x - size.width - size.columnGap);
    const draw = box.closest('.tc-draw')!, bottom = box.getBoundingClientRect().top - draw.getBoundingClientRect().top + target.y + size.height;
    if (bottom > draw.clientHeight) draw.scrollTop += bottom - draw.clientHeight / 2;
  }, [event.id]);
  if (!layout.nodes.length) return null;
  const upper = layout.links.some(l => l.kind === 'loser');
  const line = (points: [number, number][]) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join('');
  return <section className="tc-bracket">
    <header>{titled && <h3>淘汰赛</h3>}{upper && <p className="tc-hint">实线是胜者去向。选中一场，虚线会标出败者去向。</p>}<div role="group" aria-label="晋级图大小"><button type="button" className="button small" aria-pressed={!fit} onClick={() => setFit(false)}>实际大小</button><button type="button" className="button small" aria-pressed={fit} onClick={() => setFit(true)}>适合宽度</button></div></header>
    <div ref={view} className="tc-bracket-view" tabIndex={0} role="group" aria-label="晋级图，可以拖动查看"
      onPointerDown={e => { if (e.pointerType !== 'mouse' || e.button !== 0) return; const box = e.currentTarget; drag.current = { x: e.clientX, y: e.clientY, left: box.scrollLeft, top: box.closest('.tc-draw')!.scrollTop, moved: false }; }}
      onPointerMove={e => { const d = drag.current; if (!d) return; if (!(e.buttons & 1)) { drag.current = undefined; return; } if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return; if (!d.moved) { d.moved = true; e.currentTarget.setPointerCapture(e.pointerId); } e.currentTarget.scrollLeft = d.left - e.clientX + d.x; e.currentTarget.closest('.tc-draw')!.scrollTop = d.top - e.clientY + d.y; }}
      onPointerUp={() => { const moved = drag.current?.moved; drag.current = undefined; if (moved) { const stop = (e: Event) => { e.stopPropagation(); e.preventDefault(); }; view.current!.addEventListener('click', stop, { capture: true, once: true }); setTimeout(() => view.current?.removeEventListener('click', stop, { capture: true }), 0); } }}>
      <div style={{ width: layout.width * scale, height: layout.height * scale }}><div className="tc-bracket-canvas" data-path={!!path || undefined} style={{ width: layout.width, height: layout.height, transform: scale === 1 ? undefined : `scale(${scale})` }}>
        <svg width={layout.width} height={layout.height} aria-hidden="true">{layout.links.map(l => {
          const on = !!path && path.has(l.from) && path.has(l.to);
          return l.kind === 'loser' && !on ? null : <path key={`${l.from}:${l.to}:${l.kind}`} d={line(l.points)} data-kind={l.kind} data-on={on || undefined} />;
        })}</svg>
        {layout.headings.map(h => <h4 key={`${h.stage}:${h.round}`} style={{ left: h.x, top: h.y, width: size.width }}>{roundText({ tournament: h } as unknown as Match)}</h4>)}
        {layout.nodes.map(n => <Card key={n.matchId} desk={desk} match={byId.get(n.matchId)!} selected={selected === n.matchId} dim={!!path && !path.has(n.matchId)} style={{ left: n.x, top: n.y, width: size.width, height: size.height }} />)}
      </div></div>
    </div>
  </section>;
}

export function Standings({ desk, group, cut, rules }: { desk: Desk; group?: string; cut?: number; /** Explain the order below the table. */ rules?: boolean }) {
  const { event, matches, teamName } = desk, rows: Standing[] = useMemo(() => tournamentStandings(event, matches, group), [event, matches, group]);
  const swiss = event.config.format === 'swiss', out = new Set(event.adjustments?.withdrawn?.map(w => w.teamId));
  // A manual order counts only among teams that are level at the moment.
  const ordered = (r: Standing) => event.adjustments?.ranks?.find(o => o.group === group && o.teamIds.includes(r.teamId) && rows.some(x => x !== r && x.points === r.points && o.teamIds.includes(x.teamId)));
  return <div className="tc-table"><table aria-label={group ? `${group} 组积分` : '积分'}><thead><tr><th>名次</th><th>战队</th><th className="num">胜负</th><th className="num">局分</th>{swiss && <th className="num">对手分</th>}<th className="num">积分</th></tr></thead>
    <tbody>{rows.map(r => <tr key={r.teamId} data-cut={cut === r.rank || undefined}><td className="rank">{r.rank}</td><td><span title={teamName(r.teamId)}>{teamName(r.teamId)}</span>{out.has(r.teamId) && <small>已退赛</small>}{ordered(r) && <small title={ordered(r)!.reason}>指定名次</small>}</td><td className="num">{r.wins}-{r.losses}</td><td className="num">{r.gameWins}:{r.gameLosses}</td>{swiss && <td className="num">{r.buchholz}</td>}<td className="num"><strong>{r.points}</strong>{!!r.adjustment && <small>{r.adjustment > 0 ? `已加 ${r.adjustment}` : `已扣 ${-r.adjustment}`}</small>}</td></tr>)}</tbody></table>
    {rules && <p className="tc-hint">胜一场 3 分{swiss ? '，轮空 3 分。同分依次比较对手分、' : '。同分依次比较'}净胜局、胜局、两队交手和种子顺序。</p>}</div>;
}

/** Row team against column team. Two legs show as two results in one cell. */
function Matrix({ desk, rows, group, selected }: { desk: Desk; rows: Match[]; group?: string; selected?: string }) {
  const { event, matches, state, teamName, open } = desk;
  const ids = tournamentStandings(event, matches, group).map(r => r.teamId).sort((a, b) => order(event, group, a) - order(event, group, b));
  const tag = (id: string) => state.teams.find(t => t.id === id)?.tag || teamName(id);
  const swaps = event.adjustments?.replacements ?? [], holder = (id: string) => swaps.reduce((now, r) => r.from === now ? r.to : now, id);
  const cells = new Map<string, Match[]>();
  for (const m of rows) { const key = [holder(m.blueTeamId), holder(m.redTeamId)].sort().join('|'); if (!cells.has(key)) cells.set(key, []); cells.get(key)!.push(m); }
  return <div className="tc-table tc-matrix"><table aria-label={group ? `${group} 组对战` : '对战矩阵'}><thead><tr><th />{ids.map(id => <th key={id} title={teamName(id)}>{tag(id)}</th>)}</tr></thead>
    <tbody>{ids.map(a => <tr key={a}><th title={teamName(a)}>{tag(a)}</th>{ids.map(b => <td key={b}>{a === b ? <i aria-hidden="true" /> : (cells.get([a, b].sort().join('|')) ?? []).map(m => {
      const own = holder(m.blueTeamId) === a ? 'blue' : 'red', other = own === 'blue' ? 'red' : 'blue', winner = winnerSide(m);
      return <button type="button" key={m.id} aria-pressed={selected === m.id} data-result={winner ? winner === own ? 'won' : 'lost' : undefined} aria-label={`${teamName(a)} 对 ${teamName(b)}，${matchNumber(m)}`} onClick={() => open(m.id)}>{hasScore(m) ? `${m[`${own}Score`]}:${m[`${other}Score`]}` : <small>{new Date(m.scheduledAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })}</small>}</button>;
    })}</td>)}</tr>)}</tbody></table></div>;
}
function order(event: Desk['event'], group: string | undefined, id: string) {
  const list = group ? event.groups.find(g => g.id === group)!.teamIds : event.config.teamIds, swaps = event.adjustments?.replacements ?? [];
  return list.findIndex(seed => swaps.reduce((now, r) => r.from === now ? r.to : now, seed) === id);
}

function Swiss({ desk, selected }: { desk: Desk; selected?: string }) {
  const { event, matches } = desk, rounds = Array.from({ length: event.config.swissRounds }, (_, i) => i + 1);
  const columns = useMemo(() => rounds.map(round => {
    const rows = matches.filter(m => m.tournament!.stage === 'swiss' && m.tournament!.round === round), before = new Map(tournamentStandings(event, matches, undefined, round).map(r => [r.teamId, `${r.wins + r.byes} 胜 ${r.losses} 负`]));
    const groups = new Map<string, Match[]>();
    for (const m of rows.filter(m => takesPlace(m) || m.tournament!.state === 'bye')) {
      const records = [m.blueTeamId, m.redTeamId].filter(Boolean).map(id => before.get(id)), key = !records.length ? '等待上一轮结束' : records[0] === records.at(-1) ? records[0]! : records.join(' / ');
      if (!groups.has(key)) groups.set(key, []); groups.get(key)!.push(m);
    }
    return { round, groups: [...groups].sort(([a], [b]) => parseInt(b) - parseInt(a)) };
  }), [event, matches]);
  return <div className="tc-swiss" tabIndex={0} role="group" aria-label="瑞士轮各轮对阵">{columns.map(({ round, groups }) => <section key={round}><h3>第 {round} 轮</h3>{groups.map(([record, rows]) => <div key={record}><h4>{record}</h4>
    {record === '等待上一轮结束' ? <p className="tc-hint">{rows.length} 场，{dateText(rows[0].scheduledAt)} 开始</p> : rows.map(m => <Card key={m.id} desk={desk} match={m} selected={selected === m.id} />)}</div>)}</section>)}</div>;
}
