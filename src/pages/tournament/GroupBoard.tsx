import { useState } from 'react';
import { Menu } from './common';

export type Groups = { id: string; teamIds: string[] }[];
export function moveTeam(groups: Groups, teamId: string, to: string): Groups {
  return groups.map(g => g.id === to ? { ...g, teamIds: [...g.teamIds.filter(id => id !== teamId), teamId] } : { ...g, teamIds: g.teamIds.filter(id => id !== teamId) });
}
export function swapTeams(groups: Groups, a: string, b: string): Groups {
  return groups.map(g => ({ ...g, teamIds: g.teamIds.map(id => id === a ? b : id === b ? a : id) }));
}
/** Drag between groups, or use each team's menu from the keyboard and on touch screens. */
export function GroupBoard({ groups, teamName, onChange, fixed }: { groups: Groups; teamName: (id?: string) => string; onChange: (groups: Groups) => void; /** Teams that have already played. */ fixed?: ReadonlySet<string> }) {
  const [over, setOver] = useState<string>();
  const drop = (e: React.DragEvent, group: string, target?: string) => {
    e.preventDefault(); e.stopPropagation(); setOver(undefined);
    const id = e.dataTransfer.getData('text/x-guanlan-team');
    if (!id || id === target || !groups.some(g => g.teamIds.includes(id))) return;
    if (target && fixed?.has(target)) return;
    onChange(target && !groups.find(g => g.id === group)!.teamIds.includes(id) ? swapTeams(groups, id, target) : target ? swapTeams(groups, id, target) : moveTeam(groups, id, group));
  };
  return <div className="tc-groups">{groups.map(g => <section key={g.id} data-over={over === g.id || undefined} onDragOver={e => { e.preventDefault(); setOver(g.id); }} onDragLeave={() => setOver(undefined)} onDrop={e => drop(e, g.id)}>
    <h4>{g.id} 组<small>{g.teamIds.length} 队</small></h4>
    <ol>{g.teamIds.map(id => { const locked = fixed?.has(id); return <li key={id} draggable={!locked} onDragStart={e => { e.dataTransfer.setData('text/x-guanlan-team', id); e.dataTransfer.effectAllowed = 'move'; }} onDragOver={e => e.preventDefault()} onDrop={e => drop(e, g.id, id)}>
      <span title={teamName(id)}>{teamName(id)}</span>{locked ? <small>已开赛</small> : <Menu label="调整" name={`调整${teamName(id)}的分组`}>
        {groups.filter(o => o.id !== g.id).map(o => <button type="button" key={o.id} onClick={() => onChange(moveTeam(groups, id, o.id))}>移到 {o.id} 组</button>)}
        <hr />{groups.filter(o => o.id !== g.id).flatMap(o => o.teamIds.filter(other => !fixed?.has(other)).map(other => <button type="button" key={other} onClick={() => onChange(swapTeams(groups, id, other))}>与{teamName(other)}互换</button>))}
      </Menu>}</li>; })}</ol>
  </section>)}</div>;
}
