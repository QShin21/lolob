import { StyleText } from '../StyleText';
import {reportDamage,reportDamageComposition,damageShare} from '../../../shared/postgame-damage';
import { objectiveCount, type ObjectiveKey } from '../../../shared/objective-counts';
import {matchupGoldShares} from '../../../shared/postgame-gold';
import { postgameOcrView } from '../../../shared/hud-ocr';
import type {BroadcastState,Champion,Player,Side} from '../../../shared/types';
import {currentGameResult} from '../../../shared/game-results';
import {getTeam,gold,playerKda} from '../../lib';
import {GameTime} from '../GameTime';
import {EconomyChart} from '../EconomyChart';
import {FitName} from '../FitName';
import type {ItemAssets} from '../useItemCatalog';
import {ChampionImage,Equipment,TeamMark,sidePlayers} from './ProgramPrimitives';
import {Lane} from './RuneLineup';
import {tagFit} from './tag-fit';
import {compactRunes as lineupRunes} from '../../../shared/lineup-runes';
import {runeImage} from '../../../shared/player-assets';
import './postgame-report.css';
const sides:Side[]=['blue','red'];
const valid=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=0;

function Ring({value}:{value:number|null}){return <div className="pr-ring"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="38"/><circle cx="50" cy="50" r="38" pathLength="100" strokeDasharray={`${value??0} 100`} transform="rotate(-90 50 50)"/></svg><b>{value===null?'—':`${Math.round(value)}%`}</b></div>}
export function Postgame({state,champions,items,version}:{state:BroadcastState;champions:Champion[];items:ItemAssets;version:string}){
 state=postgameOcrView(state);
 const result=currentGameResult(state),page=state.overlay.postgamePage??1,rosters={blue:sidePlayers(state,'blue'),red:sidePlayers(state,'red')};
 const maximum=Math.max(0,...state.players.map(p=>reportDamage(p,'damageDealt')??0));
 const totalKda=(side:Side)=>rosters[side].length===5&&rosters[side].every(p=>p.statsAvailable!==false)?['kills','deaths','assists'].map(key=>rosters[side].reduce((s,p)=>s+p[key as 'kills'],0)).join('/'):'—';
 const objective=(side:Side,key:ObjectiveKey)=>state.mode==='live'?(objectiveCount(state,side,key)??'未采集'):(state.stats[side].objectivesAvailable===false?'未提供':state.stats[side][key]??'未提供');
 const metrics=[['KDA',...sides.map(totalKda)],['GOLD · 团队经济',...sides.map(s=>gold(state.stats[s].gold))],...([['TURRETS · 防御塔','towers'],['DRAKES · 小龙','dragons'],['BARONS · 大龙','barons'],['VOIDGRUBS · 虚空巢虫','voidgrubs'],['HERALDS · 峡谷先锋','heralds'],['ELDERS · 远古龙','elders']] as const).map(([label,key])=>[label,...sides.map(s=>objective(s,key))])];
 const card=(p:Player|undefined,side:Side)=><article className={`pr-card ${side}`}><ChampionImage champions={champions} id={p?.championId??''} kind="splash" art="postgameMatchup"/><FitName textTarget="reportName" textContext={{player:p}}>{p?.name??'等待选手'}</FitName><small className="pr-champion-text"><StyleText target="reportChampion" context={{player:p}}/></small><b className="pr-kda"><StyleText target="reportKda" context={{player:p,value:playerKda(p,true)}}>{playerKda(p,true)}</StyleText></b><div className="pr-runes">{lineupRunes(p).map(id=><img key={id} src={runeImage(id)}/>)}</div><Equipment player={p} items={items} version={version}/></article>;
 return <section className={`cast-postgame postgame-report page-${page}`}><div className="pr-caption"><span><StyleText target="reportCaption">{state.match.title}<br/>{state.match.subtitle}</StyleText></span><span>POST GAME REPORT · {page}/3</span></div><header className="pr-header"><strong style={tagFit(getTeam(state,'blue')?.tag)}><StyleText target="reportTeam" context={{team:getTeam(state,'blue')}}>{getTeam(state,'blue')?.tag}</StyleText></strong><TeamMark team={getTeam(state,'blue')}/><b className="blue">{result?.winner?(result.winner==='blue'?'WIN':'LOSS'):'待确认'}{page===2&&` ${state.match.blueScore}`}</b><div><GameTime state={state}/><small><StyleText target="reportGame">GAME TIME · 第 {state.match.game} 局</StyleText></small></div><b className="red">{page===2&&`${state.match.redScore} `}{result?.winner?(result.winner==='red'?'WIN':'LOSS'):'待确认'}</b><TeamMark team={getTeam(state,'red')}/><strong style={tagFit(getTeam(state,'red')?.tag)}><StyleText target="reportTeam" context={{team:getTeam(state,'red')}}>{getTeam(state,'red')?.tag}</StyleText></strong></header>
 {page!==2?<div className="pr-overview"><div className={`pr-gold ${page===3?'pr-damage':''}`}>{Array.from({length:5},(_,i)=>{
   const shares=matchupGoldShares(rosters.blue[i]?.gold,rosters.red[i]?.gold);
   return <div className="pr-gold-pair" key={i}>{sides.map(side=>{const p=rosters[side][i],composition=page===3?reportDamageComposition(p):null,compositionTotal=composition?composition.physical+composition.magic+composition.true:0,value=page===3?reportDamage(p,'damageDealt'):p?.gold;return <div className={`pr-gold-player ${side}`} key={side}><ChampionImage champions={champions} id={p?.championId??''}/><div><div className="pr-gold-label"><FitName textTarget="reportName" textContext={{player:p}}>{p?.name??'等待选手'}</FitName><b><StyleText target="reportGoldLabel" context={{player:p,value:valid(value)?String(Math.round(value)):'',label:page===3?'对英雄伤害':'金币'}}>{valid(value)?page===3?(value>=1000?`${(value/1000).toFixed(1)}K`:String(Math.round(value))):gold(value):'未采集'}</StyleText></b></div><div className="pr-bar" aria-label={page===3?`${p?.name??'选手'} 对英雄伤害 ${valid(value)?Math.round(value):'未采集'}`:undefined}>{page===3&&(composition?<span className="pr-damage-composition" style={{width:`${valid(value)&&maximum>0?value/maximum*100:0}%`}}>{(['physical','magic','true'] as const).map(kind=><i key={kind} className={kind} style={{width:`${compositionTotal>0?composition[kind]/compositionTotal*100:0}%`}}/>)}</span>:<i data-damage={value} style={{width:`${valid(value)&&maximum>0?value/maximum*100:0}%`}}/>)}</div>{page===3&&<div className="pr-damage-types" aria-label={`${p?.name??'选手'} 伤害类型`}>{(['physical','magic','true'] as const).map(kind=><span key={kind} className={kind}>{{physical:'物',magic:'魔',true:'真'}[kind]} {composition?Math.round(composition[kind]).toLocaleString('en-US'):'—'}</span>)}</div>}</div></div>})}
    {page===1&&<div className={`pr-gold-comparison ${shares?'':'is-unavailable'}`} aria-label={shares?`对位经济比例 蓝方 ${(shares[0]*100).toFixed(1)}% 红方 ${(shares[1]*100).toFixed(1)}%`:'对位经济比例暂无有效数据'}>
      <i className="blue" style={{flexGrow:shares?.[0]??1}}/><i className="red" style={{flexGrow:shares?.[1]??1}}/>
    </div>}
   </div>;
 })}<p>{page===3?'对英雄伤害 · 物理 / 魔法 / 真实构成':'GOLD EARNED · 英雄经济'}</p></div><div className="pr-metrics">{metrics.map(([label,b,r])=><div key={label}><b>{b}</b><span>{label}</span><b>{r}</b></div>)}</div><div className="pr-bans">{sides.map(side=><div key={side}>{Array.from({length:5},(_,i)=><ChampionImage key={i} champions={champions} id={state.draft[`${side}Bans`][i]??''} kind="splash"/>)}</div>)}<strong>BANS</strong></div><div className="pr-economy"><EconomyChart state={state}/></div></div>:<div className="pr-matchups"><div className="pr-table-heading blue"><span/><span>DMG%</span><span>DT%</span><span>KP%</span></div><div/><div className="pr-table-heading red"><span>DMG%</span><span>DT%</span><span>KP%</span><span/></div>{Array.from({length:5},(_,i)=><div className="pr-matchup" key={i}>{sides.map(side=>{const p=rosters[side][i],kills=state.stats[side].kills,available=rosters[side].length===5&&rosters[side].every(p=>p.statsAvailable!==false);return <div className={`pr-player ${side}`} key={side}>{side==='blue'&&card(p,side)}<Ring value={damageShare(p,rosters[side],'damageDealt')}/><Ring value={damageShare(p,rosters[side],'damageTaken')}/><Ring value={p&&available?(kills>0?Math.min(100,(p.kills+p.assists)/kills*100):0):null}/>{side==='red'&&card(p,side)}</div>})}<div className="pr-lane"><Lane index={i}/></div></div>)}</div>}
 <footer><span>{state.match.format} · {state.match.blueScore}:{state.match.redScore}</span><span>{result?'本局已保存数据':'当前观测 · 终局尚未确认'}{page===3?' · 对英雄伤害统计':state.mode==='live'?' · 最后有效观战样本':''} · 未采集表示缺少对应数据{page===2?' · DMG 伤害占比 / DT 承伤占比 / KP 参团率':''}</span><span>GUANLAN · {page}/3</span></footer></section>;
}
