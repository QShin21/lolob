import { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { RemoteMatchPlayer, RemoteSummary } from '../../shared/remote';
import type { Side } from '../../shared/types';
import { gold, time } from '../lib';
import { Banners, MyMicrophone, People, ReturnPicture, TopBar, useRemote, Volumes } from './parts';
import type { DeskProps } from './RemoteApp';

export function ScoreStrip({ summary }: { summary?: RemoteSummary }) {
  if (!summary) return <div className="remote-score"/>;
  const team = (side: Side) => { const t = summary.teams[side]; return <span className="remote-score-team" data-side={side}>{t.logo && <img src={t.logo} alt=""/>}<strong title={t.name}>{t.tag || t.name || (side === 'blue' ? '蓝方' : '红方')}</strong></span>; };
  return <div className="remote-score" aria-label="比分">
    {team('blue')}<b className="gl-num">{summary.teams.blue.score} : {summary.teams.red.score}</b>{team('red')}
    <span className="remote-score-meta gl-num">第 {summary.game} 局 · {summary.format}{summary.gameTime > 0 && ` · ${time(summary.gameTime)}${summary.paused ? ' 暂停' : ''}`}</span>
  </div>;
}

const shown = (value: number | null) => value ?? '—';
function Players({ summary }: { summary?: RemoteSummary }) {
  const [open, setOpen] = useState(true);
  const players = summary?.players ?? [], started = players.length > 0 && (summary?.gameTime ?? 0) > 0;
  const row = (p: RemoteMatchPlayer) => <tr key={p.id} data-dead={!p.alive}>
    <th scope="row" title={`${p.name} · ${p.champion}`}><span>{p.name || '—'}</span><small>{p.champion || '—'}</small></th>
    <td>{p.kills === null ? '—' : `${p.kills}/${shown(p.deaths)}/${shown(p.assists)}`}</td><td>{shown(p.cs)}</td><td>{gold(p.gold)}</td>
  </tr>;
  return <section className="remote-side-section remote-players" aria-label="选手数据">
    <h2>选手数据<button className="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? <>收起<ChevronUp size={13}/></> : <>展开<ChevronDown size={13}/></>}</button></h2>
    {open && (started ? <table><thead><tr><th scope="col">选手</th><th scope="col">K/D/A</th><th scope="col">补刀</th><th scope="col">经济</th></tr></thead>
      {(['blue', 'red'] as const).map(side => <tbody key={side} data-side={side}>{players.filter(p => p.team === side).map(row)}</tbody>)}
    </table> : <p className="muted">比赛尚未开始，进入对局后自动更新</p>)}
  </section>;
}

export function CommentatorDesk({ leave }: DeskProps) {
  const { link } = useRemote();
  const [sidebar, setSidebar] = useState(true), summary = link.view?.summary;
  return <div className="remote-desk remote-desk-commentator" data-sidebar={sidebar}>
    <TopBar title={summary?.title ?? ''} sidebar={sidebar} onSidebar={() => setSidebar(!sidebar)} onLeave={leave}/>
    <Banners/>
    <main><ReturnPicture>{!sidebar && <MyMicrophone compact/>}</ReturnPicture><ScoreStrip summary={summary}/></main>
    {sidebar && <aside><MyMicrophone/><People/><Volumes gameAudio={link.engine.game}/><Players summary={summary}/></aside>}
  </div>;
}
