import { displayPatch } from '../../shared/game-patch';
import { gameLayout, relativeRect } from '../../shared/game-layout';
import {FitName} from './FitName';
import { memo, useEffect, useState, type CSSProperties } from 'react';
import type { BroadcastState, Champion, Player, Side } from '../../shared/types';
import { runeImage, summonerSpellImage } from '../../shared/player-assets';
import { hasPlayerFeeds, resolvedPlayerFeed, playerFeedControl } from '../../shared/player-feeds';
import { bottomGoldDifference, bottomEquipment, bottomItemSlots, bottomPlayers } from '../../server/bottom-scoreboard';
import { championArtwork } from '../../shared/champion-art';
import { championFor, getTeam, playerCs, playerKda, playerVision, playerGoldText } from '../lib';
import { dataDragonItemImage, type ItemAssets } from './useItemCatalog';
import { useUltimateIcons } from './useUltimateIcons';
import { useClockValue, useLiveClock, type LiveClock } from './GameTime';
import { activeBuffs, cooldownView, telemetryFresh, type Cooldown } from '../../shared/player-telemetry';
import { TeamMark } from './program/ProgramPrimitives';
import './hud.css';
import './live-bottom.css';

function CooldownMask({cooldown,time,clock,fresh}:{cooldown?:Cooldown;time:number;clock?:LiveClock;fresh:boolean}) {
  const fraction=useClockValue(clock,now=>cooldownView(cooldown,clock?now:time,fresh).fraction);
  return <span className="lb-cooldown-mask" style={{background:`conic-gradient(transparent 0deg ${360-fraction*360}deg, rgba(0,0,0,.76) ${360-fraction*360}deg 360deg)`}}/>;
}
/** With a `clock` only the running mask follows every tick; the icon renders again when its text or state changes. */
export function Icon({src,label,missing='',className='',cooldown,time=0,clock:shared,fresh=true}:{src?:string;label:string;missing?:string;className?:string;cooldown?:Cooldown;time?:number;clock?:LiveClock;fresh?:boolean}) {
  const [failed,setFailed]=useState(false);
  useEffect(()=>setFailed(false),[src]);
  const clock=fresh&&cooldown?.state==='cooldown'?shared:undefined;
  const elapsed=useClockValue(clock,now=>Math.ceil(cooldownView(cooldown,now,fresh).remaining));
  const cd=clock?{state:elapsed>0?'cooldown' as const:cooldownView(cooldown,clock.now,fresh).state,remaining:elapsed,seconds:elapsed>0&&elapsed<=10?elapsed:null}:cooldownView(cooldown,time,fresh),status=cd.state==='cooldown'?`冷却 ${Math.ceil(cd.remaining)} 秒`:cd.state==='ready'?'就绪':cd.state==='unlearned'?'尚未学习':'冷却状态未知';
  return <span className={`lb-icon ${className} ${!src||failed?'is-unavailable':''} ${cooldown?'cd-'+cd.state:''}`} title={failed?`${label} · 图标加载失败`:cooldown?`${label} · ${status}`:label} data-cooldown-state={cd.state}>
    {src&&!failed?<img src={src} alt={label} onError={()=>setFailed(true)}/>:missing&&<span className="lb-icon-fallback">{missing}</span>}
    {cd.state==='cooldown'&&<CooldownMask cooldown={cooldown} time={time} clock={clock} fresh={fresh}/>}
    {cd.seconds!==null&&<b className="lb-cooldown-seconds">{cd.seconds}</b>}
  </span>;
}
function Spells({player,version,clock,fresh}:{player?:Player;version:string;clock:LiveClock;fresh:boolean}) {
  return <div className="lb-spells" aria-label="召唤师技能">{Array.from({length:2},(_,i)=>{
    const spell=player?.summonerSpells?.[i];
    return <Icon key={i} src={summonerSpellImage(spell,version)} label={spell?.name||'召唤师技能未提供'} missing="?" cooldown={spell?.cooldown} clock={clock} fresh={fresh}/>;
  })}</div>;
}
function Runes({player}:{player?:Player}) {
  const keystone=player?.runeSelection?.keystoneId??player?.runeIds?.[0];
  const secondary=player?.runeSelection?.secondaryTreeId??(player?.runeIds&&player.runeIds.length>=3?player.runeIds[2]:undefined);
  return <div className="lb-runes" aria-label="主符文与副系">
    <Icon src={runeImage(keystone)} label={keystone?`主符文 ${keystone}`:'主符文未提供'} missing="?"/>
    <Icon src={runeImage(secondary)} label={secondary?`副系符文 ${secondary}`:'副系符文未提供'} missing="?"/>
  </div>;
}
export function Meter({current,max,kind,label}:{current?:number;max?:number;kind:string;label:string}) {
  const available=current!=null&&Number.isFinite(current)&&max!=null&&Number.isFinite(max)&&max>0;
  const percentage=available?Math.max(0,Math.min(100,current!/max!*100)):0;
  return <span className={`lb-meter ${kind} ${available?'':'is-unavailable'}`} title={available?`${label} ${Math.round(current!)} / ${Math.round(max!)}`:`${label}未提供`} aria-label={available?`${label} ${Math.round(percentage)}%`:`${label}未提供`}>
    <i style={{width:`${percentage}%`}}/>
  </span>;
}
function scoreboardName(name:string) {
  let result='',length=0;
  for(const character of name){const width=/\p{Script=Han}/u.test(character)?2:1;if(length+width>16)break;result+=character;length+=width;}
  return result;
}
function Identity({player,ultimateIcon,clock,fresh}:{player?:Player;ultimateIcon?:string;clock:LiveClock;fresh:boolean}) {
  const ultimate=player?.ultimate,state=ultimate?.state||'unknown';
  const status=state==='ready'?'终极技能就绪':state==='unlearned'?'终极技能尚未学习':state==='cooldown'?`终极技能冷却${ultimate?.cooldownRemaining!=null?` ${Math.ceil(ultimate.cooldownRemaining)} 秒`:''}`:'终极技能状态未提供';
  return <div className="lb-identity">
    <div className="lb-identity-line">
      <FitName className="lb-player-name" textTarget="liveName" textContext={{player}}>{scoreboardName(player?.name||'—')}</FitName>
    </div>
    <div className="lb-status-line">
      <span className={`lb-ultimate ${fresh?state:'unknown'}`} title={status} aria-label="终极技能">
        <Icon src={ultimate?.icon||ultimateIcon} label="终极技能" missing="R" cooldown={ultimate??{state:'unknown'}} clock={clock} fresh={fresh}/>
      </span>
      <div className="lb-vitals">
      <Meter current={fresh?player?.experience:undefined} max={player?.maxExperience} kind="experience" label="当前等级经验"/>
      <Meter current={fresh?player?.health:undefined} max={player?.maxHealth} kind="health" label="生命值"/>
      <Meter current={fresh?player?.resource:undefined} max={player?.maxResource} kind={`resource ${(player?.resourceType||'mana').toLowerCase()}`} label="资源值"/>
      </div>
    </div>
  </div>;
}
function Inventory({player,items,version,clock,fresh}:{player?:Player;items:ItemAssets;version:string;clock:LiveClock;fresh:boolean}) {
  const vision=useClockValue(clock,()=>playerVision(player));
  const slots=bottomItemSlots(player),quest=player?.roleQuest;
  const itemIcon=(id:number,slot:number)=><span className="lb-item-slot" key={slot}>
    <Icon src={items[id]?.image||dataDragonItemImage(version,id)} label={id?(items[id]?.name||`装备 ${id}`):'空装备栏'} cooldown={player?.itemCooldowns?.find(c=>c.slot===slot&&c.itemId===id)?.cooldown} clock={clock} fresh={fresh}/>
    {player?.itemCounts?.[slot]!=null&&player.itemCounts[slot]>1&&<b className="lb-item-count">{player.itemCounts[slot]}</b>}
  </span>;
  const questKnown=quest?.completed!=null;
  const questLabel=questKnown?`分路任务${quest?.completed?'已完成':'进行中'}${quest?.progress!=null?` ${quest.progress}${quest.maxProgress!=null?` / ${quest.maxProgress}`:''}`:''}`:'分路任务状态未提供';
  return <div className="lb-inventory" aria-label="装备、分路任务与饰品">
    <div className="lb-items">{bottomEquipment(player,items).map(({id,slot})=>itemIcon(id,slot))}</div>
    {questKnown&&<div className={`lb-quest ${questKnown?quest?.completed?'is-complete':'is-pending':'is-unavailable'}`} aria-label={questLabel} title={questLabel}>
      {quest?.icon?<Icon src={quest.icon} label={questLabel}/>:<span className="lb-quest-mark">{questKnown?quest?.completed?'✓':'◇':'?'}</span>}
    </div>}
    <div className="lb-trinket" title={vision!=='—'?`视野得分 ${vision}`:'视野得分未提供'}>
      <span className="lb-vision-score">{vision}</span>
      <Icon src={items[slots[6]]?.image||dataDragonItemImage(version,slots[6])} label={slots[6]?(items[slots[6]]?.name||'饰品'):'空饰品栏'} cooldown={player?.itemCooldowns?.find(c=>c.slot===6&&c.itemId===slots[6])?.cooldown} clock={clock} fresh={fresh}/>
    </div>
  </div>;
}
const PlayerRow=memo(function PlayerRow({player,champions,items,version,side,ultimateIcon,clock,available}:{player?:Player;champions:Champion[];items:ItemAssets;version:string;side:Side;ultimateIcon?:string;clock:LiveClock;available:boolean}) {
  const champion=championFor(champions,player?.championId||'');
  const fresh=useClockValue(clock,time=>available&&telemetryFresh(player?.telemetry,time));
  const baron=useClockValue(clock,time=>activeBuffs(player?.buffs,time,fresh,!!player?.isDead).baron);
  const elder=useClockValue(clock,time=>activeBuffs(player?.buffs,time,fresh,!!player?.isDead).elder);
  const respawn=useClockValue(clock,time=>fresh&&player?.isDead?Math.ceil(player.respawnAt!==undefined?Math.max(0,player.respawnAt-time):player.respawnTimer??0):undefined);
  const gold=useClockValue(clock,()=>playerGoldText(player)),goldParts=gold.match(/^(\d+)\((\d+)\)$/);
  return <div className={`lb-player-row ${side} ${player?.isDead?'is-dead':''}`} aria-label={`${player?.name||'等待选手'} 英雄、状态、装备、视野、剩余金币、总经济、KDA 与补刀`}>
    <Inventory player={player} items={items} version={version} clock={clock} fresh={fresh}/><Runes player={player}/><Spells player={player} version={version} clock={clock} fresh={fresh}/>
    <div className={`lb-champion ${baron?'has-baron':''} ${elder?'has-elder':''}`} style={champion&&{'--champion-art':`url("${championArtwork(champion,'postgameMatchup')}")`} as CSSProperties} title={`${player?.name||'等待选手'} · ${champion?.name||'英雄待定'}${baron?' · 男爵增益':''}${elder?' · 远古龙增益':''}`}>
      {champion&&<img src={champion.image} alt={champion.name}/>}
      <b className="lb-level">{player?.level&&player.level>0?player.level:'—'}</b>
      {player?.isDead&&<span className="lb-respawn">{respawn!=null&&respawn>0?respawn:'—'}</span>}
    </div>
    <Identity player={player} ultimateIcon={ultimateIcon} clock={clock} fresh={fresh}/>
    <span className="lb-player-gold" aria-label={`剩余金币（总经济） ${gold}`} title={`剩余金币（总经济） ${gold}`}>{goldParts?<><b>{goldParts[1]}</b><small>({goldParts[2]})</small></>:gold}</span>
    <div className="lb-stat-column"><FitName className="lb-cs">{String(playerCs(player))}</FitName><FitName className="lb-kda">{playerKda(player,true)}</FitName></div>
  </div>;
});
/** Gold samples expire on their own, so the difference follows the clock even without new data. */
function Lead({state,blue,red,clock}:{state:BroadcastState;blue?:Player;red?:Player;clock:LiveClock}) {
  const delta=useClockValue(clock,()=>state.overlay.goldDiff?bottomGoldDifference(state.mode,blue,red):null);
  const value=Math.abs(Math.round(delta??0)),memory=blue?.goldSource==='memory'&&red?.goldSource==='memory';
  return <div className={`lb-lead ${delta==null?'unavailable':delta>0?'blue':delta<0?'red':'even'}`} title={delta==null?'等待双方有效累计金币':`${delta>0?'蓝方领先':delta<0?'红方领先':'双方持平'} · 累计金币差 ${value}${memory?' · 只读遥测':''}`}>
    <b className={delta?`hud-lead ${delta>0?'blue':'red'}`:undefined}>{delta==null?'—':value<10000?value:`${(value/1000).toFixed(1)}K`}</b>
  </div>;
}
const gameLabel=(state:BroadcastState)=>/^BO1$/i.test(state.match.format)?state.match.format:`${state.match.format} · 第 ${state.match.game} 局`;
export function PlayerFeed({state,side,layout=gameLayout(state.gameCaptureSize)}:{state:BroadcastState;side:Side;layout?:ReturnType<typeof gameLayout>}) {
  const feed=resolvedPlayerFeed(state,side),[failedUrl,setFailedUrl]=useState('');
  const picture=feed.mode==='image'&&feed.imageUrl!==failedUrl?feed.imageUrl:'';
  return <div style={relativeRect(layout[side],layout.strip)} className={`lb-feed ${side} ${feed.mode==='camera'?'is-camera':picture?'is-image':'is-empty'}`} data-feed-index={playerFeedControl(state.overlay).activeIndex} aria-label={`${side==='blue'?'蓝':'红'}方选手画面`}>
    {picture&&<img src={picture} style={{objectPosition:`${feed.focusX??50}% ${feed.focusY??35}%`}} alt={feed.label||'选手图片'} onError={()=>setFailedUrl(picture)}/>}
    {feed.mode!=='camera'&&!picture&&<TeamMark team={getTeam(state,side)}/>}
    {feed.label&&<div className="lb-nameplate"><FitName className="hud-centered">{feed.label}</FitName></div>}
  </div>;
}
export function LiveBottom({state,champions,items,version,layout=gameLayout(state.gameCaptureSize,hasPlayerFeeds(state))}:{state:BroadcastState;champions:Champion[];items:ItemAssets;version:string;layout?:ReturnType<typeof gameLayout>}) {
  const patch=displayPatch(state),feeds=hasPlayerFeeds(state);
  const clock=useLiveClock(state);
  const available=state.connections.live.status==='connected'&&!state.gameClock?.awaitingLiveSample;
  const blue=bottomPlayers(state,'blue'),red=bottomPlayers(state,'red');
  const ultimateIcons=useUltimateIcons(version,state.players.map(player=>championFor(champions,player.championId)?.id||player.championId));
  const ultimateFor=(player?:Player)=>{const champion=championFor(champions,player?.championId||'');return champion?ultimateIcons[champion.id]:undefined;};
  return <div className="live-bottom hud" aria-label="局内底部转播包装">
    <div className="lb-patch" style={relativeRect(layout.patch,layout.game)} aria-label={patch?`赛事与游戏版本 ${patch}`:'赛事与局号'}>
      <strong className="lb-event">{state.overlay.bottomTitle?.trim()||state.match.title||'GUANLAN'}</strong>
      <p>{patch&&<span className="lb-patch-version"><small>PATCH</small><b><FitName textTarget="patchText">{patch}</FitName></b></span>}<em>{gameLabel(state)}</em></p>
    </div>
    <div className="lb-strip" style={relativeRect(layout.strip,layout.game)}>
    {feeds&&<PlayerFeed state={state} side="blue" layout={layout}/>}
    {state.overlay.players&&<section className={`lb-scoreboard ${layout.wide?'is-wide':'is-compact'}`} style={relativeRect(layout.roster,layout.strip)} aria-label="底部十人计分板">
      <div className="lb-scoreboard-rows">{Array.from({length:5},(_,i)=>{
        return <div className="lb-pair" key={i}>
          <PlayerRow player={blue[i]} champions={champions} items={items} version={version} side="blue" ultimateIcon={ultimateFor(blue[i])} clock={clock} available={available}/>
          <Lead state={state} blue={blue[i]} red={red[i]} clock={clock}/>
          <PlayerRow player={red[i]} champions={champions} items={items} version={version} side="red" ultimateIcon={ultimateFor(red[i])} clock={clock} available={available}/>
        </div>;
      })}</div>
    </section>}
    {feeds&&<PlayerFeed state={state} side="red" layout={layout}/>}
    </div>
  </div>;
}
