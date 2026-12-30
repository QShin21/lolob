import { publicPatch } from '../shared/game-patch';
import { RemoteObs, type RemoteAudio } from './remote-obs';
import { applyAutomaticSides } from './player-identity';
import { autoAdvanceGame } from './auto-next-game';
import { clientRiotId } from '../shared/player-identity';
import type { PostgameCollector } from './postgame-archive';
import { broadcastEventFields } from '../shared/broadcast-analysis';
import { liveChampionId } from '../shared/champion-identity';
import { neutralObjectives, ObjectiveEventContinuity } from './neutral-objectives';
import {enrichPostgame} from './postgame-data';
import { ObserverTelemetry } from './observer-telemetry';
import {coherentPlayback,ReplaySampleHistory,type PlaybackMark} from './replay-sampling';
import {focusReplayCamera} from './replay-camera';
import type {ReplayMoment,ReplayCameraStatus} from '../shared/replay-director';
import {selectedRuneIds} from '../shared/lineup-runes';
import {selectedStatRuneIds} from '../shared/stat-runes';
import { captureGameFrame } from './game-frame';
import { ObsCustomScenes } from './obs-custom-scenes';
import { bundledChampions, bundledChampionVersion, localChampionAssets } from '../shared/champion-art';
import https from 'node:https';
import { randomUUID } from 'node:crypto';
import { updateAlerts } from './production';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ObsClient } from './obs-client';
import { ObsBroadcast } from './obs-broadcast';
import type { TransitionConfig } from '../shared/broadcast-transitions';
import { ObsEngine, engineScene, enginePreviewScene, type ObsEngineOptions } from './obs-engine';
import { LocalApiError, diagnoseReplay, enableReplayApi, currentGameProcess, findReplayConfig, validPlayback, type ReplayDiagnostics } from './replay';
import { EconomyBridge } from './economy';
import { activePlayerFeedPair, playerFeedPairs, playerFeedControl, resolvedPlayerFeed, showsPlayerFeeds } from '../shared/player-feeds';
import { normalizePlayerDetails } from './player-details';
import { absorbTerminalGameSample, acceptNextGameSample, explicitWinner, finalizeGame, lcuWinner, matchingTerminalGameSample, sourceGameId } from './game-results';
import { currentGameResult } from '../shared/game-results';
import { captureLiveDraft, observeLcuDraft } from './draft-history';
import type { BroadcastState, Champion, DraftState, GameClockSample, GameEvent, Player, Side, TeamStats } from '../shared/types';
import { gameClockMatchKey } from '../shared/game-clock';
import { clearLiveData, fallbackChampions, ValidationError, record, str } from './state';
import { applyIdentity, ensureProduction, programState, productionKey } from '../shared/production';
import { ObsProduction } from './obs-production';
import { ObsCollaboration } from './obs-collaboration';

const runFile=promisify(execFile);
type Json=Record<string,any>;
const n=(value:unknown,fallback=0):number=>typeof value==='number'&&Number.isFinite(value)?value:fallback;
const text=(value:unknown,fallback=''):string=>typeof value==='string'?value:fallback;
const roleNames:Record<string,string>={TOP:'上单',JUNGLE:'打野',MIDDLE:'中单',MID:'中单',BOTTOM:'下路',ADC:'下路',UTILITY:'辅助',SUPPORT:'辅助'};
const roleOrder=['上单','打野','中单','下路','辅助'];
const list=(v:unknown):Json[]=>Array.isArray(v)?v.filter(i=>i&&typeof i==='object'):[];
export function localJson(port:number,pathname:string,options:{authorization?:string;method?:string;body?:unknown}={}):Promise<any>{
  if(!Number.isInteger(port)||port<1||port>65535||!pathname.startsWith('/'))throw new ValidationError('本地接口地址无效');
  return new Promise((resolve,reject)=>{const payload=options.body===undefined?undefined:JSON.stringify(options.body);const req=https.request({hostname:'127.0.0.1',port,path:pathname,method:options.method??'GET',rejectUnauthorized:false,timeout:3000,headers:{Accept:'application/json',...(options.authorization?{Authorization:options.authorization}:{}),...(payload?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}:{})}},res=>{const buffers:Buffer[]=[];let size=0;res.on('data',(b:Buffer)=>{size+=b.length;if(size>5*1024*1024){req.destroy(new LocalApiError('本地接口响应过大','oversize',port,pathname));return;}buffers.push(b);});res.on('end',()=>{if((res.statusCode??500)>=400){reject(new LocalApiError(`本地接口返回 HTTP ${res.statusCode}`,'http',port,pathname,res.statusCode));return;}try{const raw=Buffer.concat(buffers).toString('utf8');resolve(raw?JSON.parse(raw):{});}catch{reject(new LocalApiError('本地接口返回了无效 JSON','invalid-json',port,pathname));}});res.on('error',()=>reject(new LocalApiError('本地接口响应中断','unavailable',port,pathname)));});req.on('timeout',()=>req.destroy(new LocalApiError('本地接口连接超时','timeout',port,pathname)));req.on('error',(error:NodeJS.ErrnoException)=>reject(error instanceof LocalApiError?error:new LocalApiError('本地接口不可用，请确认客户端或回放已经启动',error.code==='ECONNREFUSED'?'refused':'unavailable',port,pathname)));if(payload)req.write(payload);req.end();});
}
export interface LcuCredentials { port:number; password:string; protocol:'https' }
export function parseLockfile(raw:string):LcuCredentials {
  const parts=raw.trim().split(':');const port=Number(parts[2]);if(parts.length!==5||!Number.isInteger(port)||port<1||port>65535||!parts[3]||parts[4]!=='https')throw new ValidationError('lockfile 格式不正确');return {port,password:parts[3],protocol:'https'};
}
async function queryLcuProcess():Promise<LcuCredentials|undefined>{
  if(process.platform==='win32')try{
    const {stdout}=await runFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',"Get-CimInstance Win32_Process -Filter \"Name='LeagueClientUx.exe' OR Name='LeagueClient.exe'\" | Select-Object ExecutablePath,CommandLine | ConvertTo-Json -Compress"],{windowsHide:true,timeout:5000,maxBuffer:1024*1024});
    const parsed=JSON.parse(stdout||'[]');for(const p of (Array.isArray(parsed)?parsed:[parsed])){
      if(p.ExecutablePath)try{return parseLockfile(await readFile(path.join(path.dirname(p.ExecutablePath),'lockfile'),'utf8'));}catch{/* command line discovery below */}
      const command=text(p.CommandLine);const port=command.match(/--app-port[= ](\d+)/)?.[1];const password=command.match(/--remoting-auth-token[= ]([^\s"]+)/)?.[1];if(port&&password)return {port:Number(port),password,protocol:'https'};
    }
  }catch{/* credentials remain local; never log process command lines */}
}
type AdapterProbes={
  now?:()=>number;
  readLockfile?:(file:string)=>Promise<string>;
  queryLcu?:typeof queryLcuProcess;
  diagnose?:typeof diagnoseReplay;
};
class LcuDiscovery {
  private lockfilePath?:string;
  private gamePath?:string;
  private failures=0;
  private retryAt=0;
  private pending?:Promise<LcuCredentials>;
  constructor(private probes:AdapterProbes={}){}
  pathsChanged(lockfilePath:string,gamePath:string){return this.lockfilePath!==undefined&&(this.lockfilePath!==lockfilePath||this.gamePath!==gamePath);}
  async find(lockfilePath:string,gamePath:string,force=false):Promise<LcuCredentials>{
    const changed=this.pathsChanged(lockfilePath,gamePath);
    if(force&&!changed)this.retryAt=0;
    if(this.pending){
      if(!changed)return this.pending;
      await this.pending.catch(()=>{});
      return this.find(lockfilePath,gamePath,force);
    }
    this.lockfilePath=lockfilePath;this.gamePath=gamePath;
    if(changed)this.failures=this.retryAt=0;
    this.pending=this.probe(lockfilePath,gamePath);
    try{const credentials=await this.pending;this.failures=this.retryAt=0;return credentials;}
    finally{this.pending=undefined;}
  }
  private async probe(lockfilePath:string,gamePath:string):Promise<LcuCredentials>{
    const {readLockfile=file=>readFile(file,'utf8'),queryLcu=queryLcuProcess,now=Date.now}=this.probes;
    const candidates=[lockfilePath,...(gamePath?[path.join(gamePath,'lockfile'),path.join(gamePath,'LeagueClient','lockfile')]:[]),...['C:','D:','E:','F:'].flatMap(d=>[`${d}\\Riot Games\\League of Legends\\lockfile`,`${d}\\WeGameApps\\英雄联盟\\LeagueClient\\lockfile`,`${d}\\WeGameApps\\英雄联盟\\lockfile`,`${d}\\Program Files\\腾讯游戏\\英雄联盟\\LeagueClient\\lockfile`,`${d}\\Program Files (x86)\\腾讯游戏\\英雄联盟\\LeagueClient\\lockfile`,`${d}\\腾讯游戏\\英雄联盟\\LeagueClient\\lockfile`])].filter(Boolean);
    for(const file of candidates){try{return parseLockfile(await readLockfile(file));}catch{/* try next installation */}}
    if(now()>=this.retryAt){
      const credentials=await queryLcu().catch(()=>undefined);
      if(credentials)return credentials;
      this.retryAt=now()+[1000,2000,5000][Math.min(this.failures++,2)];
    }
    throw new Error('未找到国服客户端 lockfile。请启动客户端，并在设置中指定 LeagueClient\\lockfile 路径。');
  }
}
const defaultLcuDiscovery=new LcuDiscovery();
export async function discoverLcu(lockfilePath:string,gamePath:string):Promise<LcuCredentials> {
  return defaultLcuDiscovery.find(lockfilePath,gamePath);
}
function championBy(champions:Champion[],value:unknown):Champion|undefined {return champions.find(c=>c.key===Number(value)||c.id===value||c.name===value);}
const sideValue=(v:unknown):Side|undefined=>[1,100,'1','100','ORDER','BLUE'].includes(v as any)?'blue':[2,200,'2','200','CHAOS','RED'].includes(v as any)?'red':undefined;
function playerSide(p:Json,flow:Json):Side|undefined {
  const direct=sideValue(p.teamId)??sideValue(p.team);if(direct)return direct;
  const gd=flow.gameData??{};for(const [field,side]of [['teamOne','blue'],['teamTwo','red']]as const){if(list(gd[field]).some(x=>(p.puuid&&x.puuid===p.puuid)||(p.summonerId&&String(x.summonerId)===String(p.summonerId))))return side;}
  return undefined;
}
export function normalizeDraft(session:Json,flow:Json,champions:Champion[]):{draft:DraftState;players:Player[]}|null {
  const myTeam=list(session.myTeam),theirTeam=list(session.theirTeam);const roster=[...myTeam,...theirTeam];const byCell=new Map<number,Side>();
  const groupSide=(group:Json[])=>{const known=new Set(group.map(p=>playerSide(p,flow)).filter((s):s is Side=>s!==undefined));return known.size===1?[...known][0]:undefined;};
  let mySide=groupSide(myTeam),theirSide=groupSide(theirTeam);if(mySide&&theirSide&&mySide===theirSide)return null;if(mySide&&!theirSide)theirSide=mySide==='blue'?'red':'blue';else if(theirSide&&!mySide)mySide=theirSide==='blue'?'red':'blue';
  const sides=new Map<Json,Side>();for(const group of [{players:myTeam,side:mySide},{players:theirTeam,side:theirSide}])for(const p of group.players){const side=playerSide(p,flow)??group.side;if(side){sides.set(p,side);if(n(p.cellId,-1)>=0)byCell.set(p.cellId,side);}}
  if(roster.some(p=>!sides.has(p)))return null;
  const idOf=(id:unknown)=>championBy(champions,id)?.id??(Number(id)>0?String(id):'');
  // Actions are a matrix (simultaneous choices), sorted by action id for actual BP order.
  const flat:Json[]=Array.isArray(session.actions)?session.actions.flatMap((row:any)=>Array.isArray(row)?row:[row]).filter((a:any)=>a&&typeof a==='object'):[];
  flat.sort((a,b)=>n(a.id)-n(b.id));
  const remaining=n(session.timer?.adjustedTimeLeftInPhase,n(session.timer?.timeLeftInPhase));
  const draft:DraftState={bluePicks:[],redPicks:[],blueBans:[],redBans:[],bluePreselect:[],redPreselect:[],timer:Math.max(0,Math.ceil(remaining/1000)),activeTeam:'blue',action:'等待选人',locked:false};
  for(const a of flat){if(!['pick','ban'].includes(a.type))continue;const side=byCell.get(n(a.actorCellId,-1))??(typeof a.isAllyAction==='boolean'?(a.isAllyAction?mySide:theirSide):undefined);const id=idOf(a.championId);if(side&&id&&a.completed){const key=`${side}${a.type==='ban'?'Bans':'Picks'}` as 'bluePicks';draft[key].push(id);}else if(side&&id&&a.type==='pick')draft[`${side}Preselect`]!.push(id);if(a.isInProgress&&side){draft.activeTeam=side;draft.action=a.type==='ban'?'禁用英雄':'选择英雄';}}
  for(const [side,bans]of [[mySide,session.bans?.myTeamBans],[theirSide,session.bans?.theirTeamBans]]as const){if(side&&Array.isArray(bans)){const key=`${side}Bans`as const;const summary=bans.map(idOf).filter(Boolean);if(summary.length>draft[key].length)draft[key]=summary;}}
  for(const side of ['blue','red']as const){if(!flat.some(a=>a.type==='pick')&&session.timer?.phase==='FINALIZATION')draft[`${side}Picks`]=roster.filter(p=>sides.get(p)===side).map(p=>idOf(p.championId)).filter(Boolean);draft[`${side}Picks`]=draft[`${side}Picks`].slice(0,5);draft[`${side}Bans`]=draft[`${side}Bans`].slice(0,5);}
  const completedPicks=[...draft.bluePicks,...draft.redPicks];draft.locked=draft.bluePicks.length===5&&draft.redPicks.length===5&&new Set(completedPicks).size===10;
  const players=roster.flatMap((p,i)=>{const side=sides.get(p);if(!side)return [];const c=championBy(champions,p.championId);return [{id:`lcu-${p.puuid||p.summonerId||(p.cellId??i)}`,name:text(p.gameName)||text(p.displayName)||text(p.summonerName)||`选手 ${i+1}`,role:roleNames[text(p.assignedPosition).toUpperCase()]??'待分路',championId:c?.id??idOf(p.championId),championName:c?.name??'待选择',team:side,kills:0,deaths:0,assists:0,cs:0,level:1,gold:null,items:[]} satisfies Player];});
  return {draft,players};
}
export function normalizeLive(data:Json,champions:Champion[]):{players:Player[];stats:BroadcastState['stats'];events:GameEvent[];gameTime:number;ended:boolean;winner?:Side} {
  const allPlayers=list(data.allPlayers);const active=data.activePlayer;const gameTime=n(data.gameData?.gameTime);const sampledAt=new Date().toISOString();
  const activeIdentity=(p:Json):boolean=>!!active&&typeof active==='object'&&(text(active.riotId)?text(p.riotId)===text(active.riotId):!!text(active.summonerName)&&text(p.summonerName)===text(active.summonerName)&&allPlayers.filter(other=>text(other.summonerName)===text(active.summonerName)).length===1);
  const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
  const players:Player[]=allPlayers.flatMap((p,i)=>{const side=sideValue(p.team);if(!side)return [];const raw=liveChampionId(p.rawChampionName);const c=championBy(champions,raw)||championBy(champions,p.championName);const scores=p.scores??{};const statsAvailable=['kills','deaths','assists','creepScore'].every(key=>typeof scores[key]==='number'&&Number.isFinite(scores[key])&&Number.isInteger(scores[key])&&scores[key]>=0);const total=positive(p.totalGold)?p.totalGold:null;const liveItems=list(p.items);const slotted=liveItems.filter(item=>Number.isInteger(item.slot)&&item.slot>=0&&item.slot<=6);const itemSlots=slotted.length?Array<number>(7).fill(0):undefined;if(itemSlots)for(const item of slotted)itemSlots[item.slot]=Math.max(0,n(item.itemID));
    const sourceStats=p.championStats??(activeIdentity(p)?active.championStats:undefined);const combat:Partial<Player>={};if(total!==null){combat.goldSource='api';combat.goldGameTime=gameTime;combat.goldSampledAt=sampledAt;}if(positive(p.currentGold))combat.currentGold=p.currentGold;else if(activeIdentity(p)&&positive(active.currentGold))combat.currentGold=active.currentGold;for(const [source,target]of [['currentHealth','health'],['maxHealth','maxHealth'],['resourceValue','resource'],['resourceMax','maxResource']]as const)if(positive(sourceStats?.[source]))combat[target]=sourceStats[source];if(text(sourceStats?.resourceType))combat.resourceType=sourceStats.resourceType;if(typeof p.isDead==='boolean')combat.isDead=p.isDead;if(positive(p.respawnTimer))combat.respawnTimer=p.respawnTimer;
    for(const key of ['damageDealt','damageTaken'] as const){const value=key==='damageDealt'?p.totalDamageDealtToChampions:p.totalDamageTaken;if(positive(value))combat[key]=value;}
    Object.assign(combat,normalizePlayerDetails(p,activeIdentity(p)?active:undefined,gameTime,p._observerStamp??{gameTime,sampledAt,validForMs:5000,source:'api'}));
    if(p._observerStamp&&total!==null){combat.goldSource='memory';combat.goldSampledAt=p._observerStamp.sampledAt;combat.goldExpiresAt=new Date(Date.parse(p._observerStamp.sampledAt)+3000).toISOString();}
    if(p._observerScores)Object.assign(combat,{statsSource:'memory',statsSampledAt:p._observerStamp.sampledAt,statsGameTime:p._observerStamp.gameTime,statsExpiresAt:new Date(Date.parse(p._observerStamp.sampledAt)+3000).toISOString()});
    const vision=p._observerVision?p.visionScore:scores.wardScore;
    if(positive(vision))Object.assign(combat,{visionScore:vision,visionSource:p._observerVision?'memory':'api',visionSampledAt:p._observerVision?p._observerStamp.sampledAt:sampledAt,visionExpiresAt:new Date(Date.parse(p._observerVision?p._observerStamp.sampledAt:sampledAt)+3000).toISOString()});
    const fullRunes=p.fullRunes??(activeIdentity(p)?active.fullRunes:undefined);
    const fullRuneIds=selectedRuneIds(fullRunes);if(fullRuneIds)combat.fullRuneIds=fullRuneIds;
    const shards=selectedStatRuneIds(fullRunes?.statRunes);if(shards)combat.statRuneIds=shards;
    const runeIds=[p.runes?.keystone?.id,p.runes?.primaryRuneTree?.id,p.runes?.secondaryRuneTree?.id].filter((id):id is number=>Number.isInteger(id)&&id>0);if(runeIds.length)combat.runeIds=runeIds;
    return [{id:`live-${clientRiotId(p)?.display||(!text(p.riotId).includes('#')?text(p.riotId):'')||(!text(p.summonerName).includes('#')?text(p.summonerName):'')||i}`,name:text(p.riotIdGameName)||text(p.summonerName)||text(p.riotId)||`选手 ${i+1}`,role:roleNames[text(p.position).toUpperCase()]??'待分路',championId:c?.id??raw,championName:c?.name??text(p.championName,'未知英雄'),statsAvailable,...(statsAvailable?{statsSource:'api' as const,statsSampledAt:sampledAt,statsGameTime:gameTime}:{}),kills:n(scores.kills),deaths:n(scores.deaths),assists:n(scores.assists),cs:n(scores.creepScore),level:n(p.level,1),gold:total,items:liveItems.sort((a,b)=>n(a.slot)-n(b.slot)).map(i=>n(i.itemID)).filter(i=>i>0),...(itemSlots?{itemSlots}:{}),team:side,runes:[text(p.runes?.keystone?.displayName),text(p.runes?.primaryRuneTree?.displayName),text(p.runes?.secondaryRuneTree?.displayName)].filter(Boolean),...combat}];
  }).sort((a,b)=>a.team.localeCompare(b.team)||((roleOrder.indexOf(a.role)<0?5:roleOrder.indexOf(a.role))-(roleOrder.indexOf(b.role)<0?5:roleOrder.indexOf(b.role))));
  const playerNames=new Map<string,Side|undefined>();for(const p of list(data.allPlayers)){const side=sideValue(p.team);if(side)for(const value of [p.summonerName,p.riotId,p.riotIdGameName])if(typeof value==='string'&&value){if(!playerNames.has(value))playerNames.set(value,side);else if(playerNames.get(value)!==side)playerNames.set(value,undefined);}}
  const eventSide=(name:string):Side|undefined=>playerNames.get(name)??(name.match(/^Minion_T(100|200)(?:_|[A-Z])/)?.[1]==='100'?'blue':name.match(/^Minion_T(100|200)(?:_|[A-Z])/)?.[1]==='200'?'red':undefined);
  const empty=():TeamStats=>({kills:0,gold:null,towers:0,dragons:0,barons:0,elders:0,heralds:0,objectivesAvailable:Array.isArray(data.events?.Events)});const stats={blue:empty(),red:empty()};for(const side of ['blue','red']as const){const members=players.filter(p=>p.team===side);stats[side].kills=members.reduce((v,p)=>v+p.kills,0);stats[side].gold=members.length&&members.every(p=>p.gold!==null)?members.reduce((v,p)=>v+(p.gold??0),0):null;}
  let ended=false;const events:GameEvent[]=list(data.events?.Events).filter(e=>typeof e.EventTime==='number'&&Number.isFinite(e.EventTime)&&e.EventTime>=0&&e.EventTime<=gameTime+.25).map((e,i)=>{const name=text(e.EventName);const killer=text(e.KillerName);let side=eventSide(killer);let message=name;if(name==='ChampionKill')message=`${killer} 击杀 ${text(e.VictimName)}`;if(name==='FirstBlood'){side=eventSide(text(e.Recipient));message=`${text(e.Recipient)} 拿下一血`;}if(name==='DragonKill'){message=`${killer} 击杀 ${text(e.DragonType,'亚龙')}`;if(side){if(text(e.DragonType).toLowerCase()==='elder')stats[side].elders!++;else stats[side].dragons++;}}if(name==='HeraldKill'&&side)stats[side].heralds!++;if(name==='BaronKill'){message=`${killer} 击杀纳什男爵`;if(side)stats[side].barons++;}if(name==='TurretKilled'){const turret=text(e.TurretKilled);const destroyed=turret.match(/Turret_T([12])_/);if(destroyed)side=destroyed[1]==='1'?'red':'blue';message=`${side==='blue'?'蓝方':side==='red'?'红方':killer} 摧毁防御塔`;if(side)stats[side].towers++;}if(name==='GameStart')message='对局开始';if(name==='GameEnd'){message='对局结束';ended=true;}return {id:`live-${e.EventID??i}`,time:n(e.EventTime),type:name,text:message,...broadcastEventFields(e),...(side?{team:side}:{})};});
  const counts=data._observerCounts,keys=['towers','dragons','barons','voidgrubs','heralds','elders'] as const;
  if(data.gameData?.mapNumber===11&&counts&&Math.abs(counts.gameTime-gameTime)<=2&&Date.now()-Date.parse(counts.sampledAt)>=-1000&&Date.now()-Date.parse(counts.sampledAt)<=3000&&
    (['blue','red']as const).every(side=>keys.every(key=>Number.isInteger(counts.values?.[side]?.[key])&&counts.values[side][key]>=0&&counts.values[side][key]<=100))) {
    for(const side of ['blue','red']as const)Object.assign(stats[side],counts.values[side],{objectivesAvailable:true,objectivesSource:'memory',objectivesSampledAt:counts.sampledAt,objectivesExpiresAt:new Date(Date.parse(counts.sampledAt)+3000).toISOString()});
  } else for(const side of ['blue','red']as const)stats[side].objectivesAvailable=false;

  const end=list(data.events?.Events).find(e=>e.EventName==='GameEnd'&&typeof e.EventTime==='number'&&Number.isFinite(e.EventTime)&&e.EventTime>=0&&e.EventTime<=gameTime+.25);
  const winner=end?explicitWinner(end.WinningTeam??end.winningTeam):undefined;
  return {players,stats,events:events.slice(-1000),gameTime,ended,...(winner?{winner}:{})};
}
export class ChampionCatalog {
  version=bundledChampionVersion;champions=bundledChampions();private pending:Promise<void>|null=null;private loadedAt=0;
  constructor(private dataDir:string){}
  async load(update=false):Promise<void>{
    if(this.pending)return this.pending;if(Date.now()-this.loadedAt<3600000)return;
    this.pending=(async()=>{const file=path.join(this.dataDir,'champions.json');try{const cached=JSON.parse(await readFile(file,'utf8'));if(Array.isArray(cached.champions)&&cached.champions.length>0){this.champions=localChampionAssets(cached.champions);this.version=cached.version;}}catch{/* bundled fallback */}
      if(update)try{const versions=await fetch('https://ddragon.leagueoflegends.com/api/versions.json',{signal:AbortSignal.timeout(7000)}).then(r=>{if(!r.ok)throw Error();return r.json();})as string[];const version=versions[0];if(!/^\d+\.\d+\.\d+$/.test(version))throw Error();const data=await fetch(`https://ddragon.leagueoflegends.com/cdn/${version}/data/zh_CN/champion.json`,{signal:AbortSignal.timeout(7000)}).then(r=>{if(!r.ok)throw Error();return r.json();})as Json;this.version=version;this.champions=localChampionAssets(Object.values(data.data).map((c:any)=>({id:c.id,key:Number(c.key),name:c.name,title:c.title,tags:c.tags,image:`https://ddragon.leagueoflegends.com/cdn/${version}/img/champion/${c.image.full}`,splash:`https://ddragon.leagueoflegends.com/cdn/img/champion/loading/${c.id}_0.jpg`})));await mkdir(this.dataDir,{recursive:true});await writeFile(file,JSON.stringify({version:this.version,champions:this.champions}));}catch{/* use local catalog; never replace live match data */}this.loadedAt=Date.now();})();
    try{await this.pending;}finally{this.pending=null;}
  }
}
export class Adapters {
  private objectiveContinuity=new ObjectiveEventContinuity();
  private observer=new ObserverTelemetry((port,route)=>this.request(port,route));
  private remoteObs?: RemoteObs;
  remoteOutputs() { return this.remoteObs!.outputs(); }
  async remoteAudio(config: RemoteAudio, checkDelay = false) {
    const apply = async () => {
      await this.remoteObs!.configure(config, checkDelay);
      const p = this.get().production;
      if (p?.playingClipId && p.clips.find(c => c.id === p.playingClipId)?.audio === 'original') await this.productionObs.muteRemote();
    };
    if (checkDelay && this.get().connections.obs.status === 'connected') return this.requireEngine().exclusive(apply);
    return apply();
  }
  private productionOutput?:ObsProduction;
  private get productionObs(){return this.productionOutput??=new ObsProduction(this.obs,()=>this.get(),work=>this.commit(work),()=>this.engine?.companionAudio.managing??false,this.remoteObs);}
  private engine?:ObsEngine;
  private customScenes?:ObsCustomScenes;
  private customPreviewActive=false;
  private customPreviousPreview?:string;
  private customPreviousProgram?:string;
  private customPreviewSync?:Promise<void>;
  private credentials:LcuCredentials|null=null;private obs=new ObsClient();private obsPassword='';private requested=new Set<'lcu'|'live'|'replay'|'obs'>();private polling=false;
  private lcuDiscovery:LcuDiscovery;
  private lastReplayDiagnostic?:{gamePath:string;at:number;value:ReplayDiagnostics};
  private samplingGeneration=0;
  private liveSampleSequence=0;
  private replayWriting=false;
  private sampleHistory=new ReplaySampleHistory();
  private clockIdentity='';
  private clockSessionId=randomUUID();
  private clockDiscontinuity=0;
  private replayClock?:GameClockSample;
  private lastLiveReading?:{time:number;at:number};
  private awaitingLiveAfterSeek=false;
  private replaySampleMonotonic=0;
  private playerFeedsSignature='';
  private playerFeedsSync?:Promise<{applied:boolean;scenes?:string[];detail?:string}>;
  private playerFeedsRetry?:{signature:string;after:number;detail:string};
  private cameraPreviewPrepared=false;
  private broadcastOutput=new ObsBroadcast(()=>this.get().connections.obs.status==='connected',(request,data)=>this.obs.call(request,data));
  private transitionDataDir='';
  constructor(private get:()=>BroadcastState,private commit:(work:(s:BroadcastState)=>void)=>void,private catalog:ChampionCatalog,private request:typeof localJson=localJson,private economy?:EconomyBridge,private archives?:PostgameCollector,private probes:AdapterProbes={}){this.lcuDiscovery=new LcuDiscovery(probes);this.obs.on('ConnectionClosed',()=>{this.playerFeedsSignature='';this.playerFeedsRetry=undefined;this.cameraPreviewPrepared=false;if(this.requested.has('obs'))this.status('obs','disconnected','OBS WebSocket 已断开');});this.obs.on('Identified',()=>{this.playerFeedsSignature='';this.playerFeedsRetry=undefined;this.cameraPreviewPrepared=false;});this.obs.on('ConnectionError',()=>this.status('obs','error','OBS WebSocket 连接失败'));}
  setPassword(password:string){this.obsPassword=password;}
  private ensureClockSession(state:BroadcastState){const identity=JSON.stringify([gameClockMatchKey(state),state.players.map(player=>[player.id,player.championId,player.team]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])))]);if(identity===this.clockIdentity&&(state.gameClock||!this.lastLiveReading&&!this.replayClock))return;this.clockIdentity=identity;this.clockSessionId=randomUUID();this.clockDiscontinuity=0;this.replayClock=undefined;this.lastLiveReading=undefined;this.awaitingLiveAfterSeek=false;}
  private clockSample(state:BroadcastState,source:'live'|'replay',gameTime:number,speed:number,paused:boolean,at:number,forceDiscontinuity=false):GameClockSample{
    this.ensureClockSession(state);const previous=state.gameClock;const same=previous?.sessionId===this.clockSessionId&&previous.source===source;const elapsed=previous?Math.max(0,at-Date.parse(previous.sampledAt))/1000:0;const expected=previous?previous.gameTime+(previous.paused?0:elapsed*previous.speed):gameTime;
    if(forceDiscontinuity||same&&(gameTime<previous!.gameTime-.5||Math.abs(gameTime-expected)>Math.max(2,speed*.75)))this.clockDiscontinuity++;
    return {source,gameTime,speed,paused,sampledAt:new Date(at).toISOString(),sessionId:this.clockSessionId,discontinuity:this.clockDiscontinuity,matchKey:gameClockMatchKey(state),validForMs:Math.min(15000,Math.max(3000,state.settings.pollInterval*3)),...(this.awaitingLiveAfterSeek?{awaitingLiveSample:true}:{})};
  }
  private markSeek(){
    this.awaitingLiveAfterSeek=true;
    this.commit(s=>{if(s.gameClock)s.gameClock={...s.gameClock,awaitingLiveSample:true};});
  }
  private sampleReplay(data:{paused:boolean;time:number;speed:number;length?:number;seeking?:boolean},forceDiscontinuity=false){
    this.lastReplayDiagnostic=undefined;
    const at=Date.now();this.commit(state=>{
      state.connections.replay={status:'connected',detail:'Replay API 已连接 · 播放控制仅用于回放',updatedAt:new Date(at).toISOString()};
      if(state.mode!=='live'||currentGameResult(state)&&!this.reviewingReplay()||state.awaitingNextGame)return;
      this.ensureClockSession(state);
      const prior=this.replayClock,elapsed=Math.max(0,performance.now()-this.replaySampleMonotonic)/1000;
      const jumped=!!prior&&(data.time<prior.gameTime-.5||Math.abs(data.time-prior.gameTime-(prior.paused?0:elapsed*prior.speed))>Math.max(2,prior.speed*.75));
      if(forceDiscontinuity||jumped||data.seeking){this.awaitingLiveAfterSeek=true;}
      this.replaySampleMonotonic=performance.now();
      this.replayClock=this.clockSample(state,'replay',data.time,data.speed,data.paused||!!data.seeking||(typeof data.length==='number'&&Number.isFinite(data.length)&&data.time>=data.length),at,forceDiscontinuity);
      state.gameClock=this.replayClock;
    });
  }
  private async playbackMark():Promise<PlaybackMark|undefined>{
    try{const value=await this.request(2999,'/replay/playback');return validPlayback(value)?{value,at:performance.now()}:undefined;}catch{return;}
  }
  async spectatorFrame():Promise<Buffer>{return captureGameFrame(()=>this.requireEngine().spectatorFrame());}
  async initializeObsEngine(options:Omit<ObsEngineOptions,'onConnection'|'onGameCaptureSize'>){this.transitionDataDir=options.dataDir;
    this.remoteObs = new RemoteObs(this.obs, options.dataDir, () => this.get().connections.obs.status === 'connected',
      () => this.requireEngine().requireDelayWindow());
    this.customScenes=new ObsCustomScenes((request,data)=>this.obs.call(request,data),options.dataDir,this.remoteObs);this.obs.on('Identified',()=>{this.customScenes?.reset();this.customPreviewActive=false;});this.engine=new ObsEngine(this.obs,{...options,onGameCaptureSize:size=>{
    const current=this.get().gameCaptureSize;
    if(size?.width===current?.width&&size?.height===current?.height)return;
    this.commit(s=>{if(size)s.gameCaptureSize=size;else delete s.gameCaptureSize;});
  },onConnection:(status,detail)=>{this.requested.add('obs');this.status('obs',status,detail);},onUnexpectedExit:()=>this.recoverEngine()});await this.engine.initialize();}
  private engineRestarts:number[]=[];
  /** Brings the picture back. Streaming and recording are never resumed on the operator's behalf. */
  private recoverEngine(){
    const now=Date.now(),alert=(text:string)=>this.commit(s=>{updateAlerts(s,'engine',[text]);});
    this.engineRestarts=this.engineRestarts.filter(at=>now-at<600000);
    if(this.engineRestarts.length>=3){alert('直播引擎十分钟内多次意外退出，已停止自动重启。请检查显卡驱动与磁盘空间后手动启动');return;}
    this.engineRestarts.push(now);alert('直播引擎意外退出，正在自动重新启动');
    setTimeout(()=>{void this.obsEngineStart({muteMic:true}).then(()=>{this.commit(s=>{const p=ensureProduction(s);p.audioEpoch=(p.audioEpoch??0)+1;});alert('直播引擎已自动恢复，解说麦克风保持静音。请在混音台打开麦克风并核对画面，再重新开始推流与录制');}).catch(()=>alert('直播引擎自动重启失败，请在“输出 → 画面”手动启动'));},3000).unref();
  }
  private status(target:'lcu'|'live'|'replay'|'obs',status:BroadcastState['connections']['lcu']['status'],detail:string){this.commit(s=>{const updatedAt=status==='connected'?new Date().toISOString():s.connections[target].updatedAt;s.connections[target]={status,detail,...(updatedAt?{updatedAt}:{})};});
    if (target === 'obs' && status === 'connected') void this.remoteObs?.refresh().catch(() => {});
  }
  async connect(target:'lcu'|'live'|'replay'|'obs'){this.requested.add(target);this.status(target,'connecting','正在连接本地服务');try{if(target==='obs'){if(this.engine?.mode==='embedded'){await this.engine.start();this.playerFeedsRetry=undefined;await this.syncPlayerFeeds().catch(()=>{});await this.restoreCustomProgram();return;}await this.obs.disconnect().catch(()=>{});await this.obs.connect(this.get().settings.obsUrl,this.obsPassword,{rpcVersion:1,eventSubscriptions:131071});this.status('obs','connected','外部 OBS WebSocket 5.x 已连接');await this.syncPlayerFeeds().catch(()=>{});return;}
      if(target==='lcu'){await this.pollLcu(true);return;}if(target==='live'){await this.pollLive();return;}await this.pollReplay();
    }catch(error){const reported=target==='replay'?await this.replayFailure(error):error;this.status(target,'error',reported instanceof Error?reported.message:'连接失败');throw reported;}}
  private async lcuGet(endpoint:string){if(!this.credentials)throw new Error('客户端认证信息不可用');return this.request(this.credentials.port,endpoint,{authorization:`Basic ${Buffer.from(`riot:${this.credentials.password}`).toString('base64')}`});}
  async poll(){if(this.polling)return;this.polling=true;try{if(!currentGameResult(this.get()))void this.economy?.poll();for(const target of ['lcu','live','replay']as const){if(!this.requested.has(target))continue;try{if(target==='lcu')await this.pollLcu();else if(target==='live')await this.pollLive();else await this.pollReplay();}catch(error){const reported=target==='replay'?await this.replayFailure(error):error;this.status(target,'error',reported instanceof Error?reported.message:'本地接口不可用');if(target==='lcu')this.credentials=null;}}}finally{this.polling=false;}}
  private async pollLcu(force=false){
    const {lockfilePath,gamePath}=this.get().settings;
    if(force||!this.credentials||this.lcuDiscovery.pathsChanged(lockfilePath,gamePath)){
      this.credentials=null;
      this.credentials=await this.lcuDiscovery.find(lockfilePath,gamePath,force);
    }
    let flow:Json;let missingSession=false;try{flow=await this.lcuGet('/lol-gameflow/v1/session');}catch(error){if(!(error instanceof LocalApiError)||error.kind!=='http'||error.statusCode!==404)throw error;const phase=await this.lcuGet('/lol-gameflow/v1/gameflow-phase');if(typeof phase!=='string'||!phase.trim())throw new LocalApiError('LCU 游戏阶段响应无效','invalid-json',this.credentials.port,'/lol-gameflow/v1/gameflow-phase');flow={phase};missingSession=true;}const phase=text(flow.phase);let draft:ReturnType<typeof normalizeDraft>=null,accounts:unknown[]=[];if(phase==='ChampSelect'&&!missingSession){const session=await this.lcuGet('/lol-champ-select/v1/session');draft=normalizeDraft(session,flow,this.catalog.champions);const roster=[...(Array.isArray(session.myTeam)?session.myTeam:[]),...(Array.isArray(session.theirTeam)?session.theirTeam:[])];accounts=draft?.players.map((p,i)=>({team:p.team,riotIdGameName:roster[i]?.gameName,riotIdTagLine:roster[i]?.tagLine}))??[];}const endStats=['EndOfGame','WaitingForStats'].includes(phase)?await this.lcuGet('/lol-end-of-game/v1/eog-stats-block').catch(()=>null):null;
    this.commit(s=>{s.connections.lcu={status:'connected',detail:phase==='ChampSelect'&&!draft?'已连接 · 等待可确认的游戏流程与蓝红方信息':missingSession&&['None','Lobby'].includes(phase)?'已连接 · 大厅暂未创建对局，等待 BP':`已连接 · ${phase||'大厅'}`,updatedAt:new Date().toISOString()};if(s.mode!=='live')return;const id=sourceGameId(flow.gameData?.gameId??endStats?.gameId);if(currentGameResult(s)){if(['EndOfGame','WaitingForStats'].includes(phase)){finalizeGame(s,{source:'lcu',winner:lcuWinner(endStats),sourceGameId:id});enrichPostgame(s,endStats,this.catalog.champions);}if(!autoAdvanceGame(s,{phase,gameId:id,draft:draft?.draft}))return;}if(['EndOfGame','WaitingForStats'].includes(phase)&&!s.awaitingNextGame){{finalizeGame(s,{source:'lcu',winner:lcuWinner(endStats),sourceGameId:id});enrichPostgame(s,endStats,this.catalog.champions);}return;}if(phase==='ChampSelect'&&s.phase!=='draft'&&ensureProduction(s).draftMode==='auto')clearLiveData(s);if(s.settings.autoPhase){if(phase==='ChampSelect')s.phase='draft';else if(phase==='InProgress'&&!s.awaitingNextGame)s.phase='live';else if(phase==='PreEndOfGame')s.phase='live';else if(!s.awaitingNextGame)s.phase='pregame';}const production=ensureProduction(s);production.entry=phase==='ChampSelect'?'bp':['GameStart','InProgress','Reconnect'].includes(phase)?'loading':'waiting';if(draft){production.clientDraft={...structuredClone(draft),at:new Date().toISOString()};if(production.draftMode==='auto'){applyAutomaticSides(s,accounts);s.draft=draft.draft;s.players=applyIdentity(s,draft.players);}}if(production.draftMode!=='auto'&&phase==='ChampSelect')return;observeLcuDraft(s,{phase,draft:draft?.draft,players:draft?.players,gameId:flow.gameData?.gameId});});
    const archived=endStats?.gameId?this.get().gameResults?.find(r=>r.sourceGameId===String(endStats.gameId)):undefined;if(archived)void this.archives?.capture(archived.id,'eog',endStats);
    void this.archives?.tick(endpoint=>this.lcuGet(endpoint)).catch(()=>{});
  }
  private async pollLive(){
    if(this.replayWriting)return;
    if(!this.get().gameClock||this.get().gameClock?.matchKey!==gameClockMatchKey(this.get()))this.ensureClockSession(this.get());
    const generation=this.samplingGeneration,sequence=++this.liveSampleSequence,context=productionKey(this.get());
    const current=()=>generation===this.samplingGeneration&&sequence===this.liveSampleSequence&&context===productionKey(this.get())&&!this.replayWriting;
    const before=await this.playbackMark();
    if(!current())return;
    if(before?.value.seeking){this.sampleReplay(before.value);return;}
    const data=await this.request(2999,'/liveclientdata/allgamedata');
    await this.observer.enrich(data,current);
    if(!current())return;
    const after=before?await this.playbackMark():undefined;
    if(!current())return;
    if(!before&&data._observerIncoherent){
      // A kill/level-up may land between the two live reads. Drop only that
      // sample. A spectator without a Replay API cannot confirm a replay seek.
      this.status('live','connected','等待下一帧完整观战数据');return;
    }
    if(before&&(!after||!coherentPlayback(before,after,data.gameData?.gameTime)||data._observerIncoherent)){
      if(after)this.sampleReplay(after.value);
      this.markSeek();this.status('live','connected','正在同步回放位置与选手数据');return;
    }
    if(this.awaitingLiveAfterSeek&&!after){this.status('live','connected','等待回放位置确认');return;}
    this.objectiveContinuity.observe(data);const sampledAt=Date.now();const normalized=normalizeLive(data,this.catalog.champions);normalized.players=applyIdentity(this.get(),normalized.players);if(!normalized.players.length)throw new Error('游戏客户端尚未返回选手数据');if(typeof data.gameData?.gameTime!=='number'||!Number.isFinite(data.gameData.gameTime)||data.gameData.gameTime<0)throw new LocalApiError('游戏客户端未提供有效游戏时间','invalid-json',2999,'/liveclientdata/allgamedata');const sampleId=sourceGameId(data.gameData?.gameId);const reviewing=this.reviewingReplay();if(!reviewing&&this.get().replayReview)this.commit(s=>{delete s.replayReview;});if(currentGameResult(this.get())&&!reviewing){this.commit(s=>{s.connections.live={status:"connected",detail:"本局已保存赛后结果",updatedAt:new Date().toISOString()};if(normalized.ended&&matchingTerminalGameSample(s,{...normalized,sourceGameId:sampleId})){absorbTerminalGameSample(s,{...normalized,sourceGameId:sampleId});finalizeGame(s,{source:"live",winner:normalized.winner,sourceGameId:sampleId,terminal:true});}});const terminal=currentGameResult(this.get());if(terminal&&normalized.ended&&matchingTerminalGameSample(this.get(),{...normalized,sourceGameId:sampleId}))void this.archives?.capture(terminal.id,"live",data);return;}if(!reviewing&&!acceptNextGameSample({...this.get()},{...normalized,sourceGameId:sampleId})){this.status("live","connected","等待下一局客户端样本");return;}if(!reviewing)this.economy?.observePlayers(normalized.players,normalized.gameTime);const bridged=reviewing?undefined:this.economy?.resolve(normalized.gameTime,normalized.stats);if(bridged){normalized.stats=bridged.stats;normalized.players=this.economy!.resolvePlayers(normalized.players);bridged.feed.players=this.economy!.playerStatus(normalized.players);for(const side of ['blue','red']as const)normalized.stats[side].kills=normalized.players.filter(player=>player.team===side).reduce((sum,player)=>sum+player.kills,0);}this.commit(s=>{s.connections.live={status:'connected',detail:normalized.stats.blue.gold===null||normalized.stats.red.gold===null?'已连接 · 等待国服观战个人累计金币采样':bridged&&bridged.feed.source!=='api'?`Live Client 已连接 · ${bridged.feed.detail}`:'Live Client Data 已连接',updatedAt:new Date().toISOString()};if(s.mode!=='live')return;if(!reviewing&&!acceptNextGameSample(s,{...normalized,sourceGameId:sampleId}))return;if(sampleId)s.activeSourceGameId=sampleId;if(!reviewing)applyAutomaticSides(s,data.allPlayers);normalized.players=applyIdentity(s,normalized.players);ensureProduction(s).entry='verify';Object.assign(s,{players:normalized.players,stats:normalized.stats,events:normalized.events,gameTime:normalized.gameTime,neutralObjectives:neutralObjectives(data)});captureLiveDraft(s,data.gameData?.gameId);this.ensureClockSession(s);s.observerTelemetry={...this.observer.status};s.gamePatch=publicPatch(data._observerProfile)||publicPatch(data.gameData?.gameVersion)||publicPatch(this.observer.status.fileVersion)||undefined;if(after){this.awaitingLiveAfterSeek=false;this.replaySampleMonotonic=after.at;this.replayClock=this.clockSample(s,'replay',after.value.time,after.value.speed,after.value.paused,sampledAt);s.gameClock=this.replayClock;s.connections.replay={status:'connected',detail:'Replay API 已连接',updatedAt:new Date(sampledAt).toISOString()};}const stationary=!!this.lastLiveReading&&sampledAt-this.lastLiveReading.at>=300&&Math.abs(normalized.gameTime-this.lastLiveReading.time)<.01;const replayFresh=!!this.replayClock&&performance.now()-this.replaySampleMonotonic<this.replayClock.validForMs;const liveClock=this.clockSample(s,'live',normalized.gameTime,1,normalized.ended||stationary||!!this.replayClock&&!replayFresh,sampledAt);this.lastLiveReading={time:normalized.gameTime,at:sampledAt};s.gameClock=replayFresh?this.replayClock:liveClock;if(bridged)s.economyFeed=bridged.feed;if(s.selectedPlayerId&&!s.players.some(p=>p.id===s.selectedPlayerId))s.selectedPlayerId=null;if(s.settings.autoPhase)s.phase=normalized.ended?'postgame':'live';this.sampleHistory.record(this.observer.director.snapshot().session??this.clockSessionId,{gameTime:s.gameTime,players:s.players,stats:s.stats,neutralObjectives:s.neutralObjectives});s.economy=this.sampleHistory.economy(s.gameTime);this.observer.recoverFight(s);s.combatReview=this.observer.director.combatReview(s.players,s.gameTime);if(normalized.ended&&!reviewing)finalizeGame(s,{source:"live",winner:normalized.winner,sourceGameId:sampleId,terminal:true});});if(normalized.ended&&!reviewing){const result=currentGameResult(this.get());if(result)void this.archives?.capture(result.id,"live",data);}}
  private reviewingReplay(){const s=this.get(),v=this.observer.director.snapshot();return !!s.replayReview&&s.replayReview.session===v.session&&s.replayReview.key===productionKey(s)&&v.connected;}
  private directorBusy=false;
  private directorCamera?:{session:string;status:ReplayCameraStatus};
  async replayDirector(){
    const snapshot=this.observer.director.snapshot();
    const view={...snapshot,...(snapshot.connected&&this.directorCamera?.session===snapshot.session?{camera:this.directorCamera.status}:{})};
    try{const playback=await this.request(2999,'/replay/playback');if(validPlayback(playback))return {...view,playback:{time:playback.time,paused:playback.paused,speed:playback.speed,length:playback.length,seeking:!!playback.seeking}};}catch { }
    return {...view,connected:false,detail:'游戏回放控制接口暂不可用'};
  }
  async controlReplayDirector(input:unknown){
    if(this.directorBusy)throw new ValidationError('正在应用上一次回放操作');
    this.directorBusy=true;
    try{
      const p=record(input),view=await this.replayDirector();
      if(!view.connected||!view.session||p.session!==view.session)throw new ValidationError('回放连接已变化，请刷新事件列表');
      const game=await this.request(2999,'/replay/game');
      if(game.processID!==this.observer.director.processId())throw new ValidationError('游戏进程已变化，请等待重新连接');
      const body:Json={};let event:ReplayMoment|undefined;
      if(p.eventId!==undefined){event=view.moments.find(e=>e.id===p.eventId);if(!event)throw new ValidationError('该回放事件已失效');Object.assign(body,{time:event.start,paused:false,speed:1});}
      else for(const key of ['time','speed','paused'])if(p[key]!==undefined)body[key]=p[key];
      if(body.time!==undefined){const length='playback' in view?view.playback?.length:undefined;
        if(typeof body.time!=='number'||!Number.isFinite(body.time)||body.time<0||body.time>Math.max(0,length??view.coverageUntil??0))throw new ValidationError('跳转时间超出当前回放范围');}
      if(this.observer.director.snapshot().session!==view.session)throw new ValidationError('回放连接已变化，请刷新事件列表');
      await this.replay(body,true);
      if(body.time!==undefined){this.commit(s=>{s.replayReview={session:view.session,key:productionKey(s)};});const playback=await this.request(2999,'/replay/playback');if(validPlayback(playback))this.sampleReplay(playback,true);}
      if(event){
        this.directorCamera=undefined;
        const status=event.focus?await focusReplayCamera(this.request,event.focus,event.start,game.processID,()=>this.observer.director.snapshot().session===view.session):
          {status:'unavailable' as const,detail:'时间已跳转，当前事件尚无可确认的跟随单位'};
        this.directorCamera={session:view.session,status};
      }
      return await this.replayDirector();
    }finally{this.directorBusy=false;}
  }
  async enableReplay(){
    const config=await findReplayConfig(this.get().settings.gamePath,await currentGameProcess());
    if(!config){
      this.lastReplayDiagnostic=undefined;
      throw new ValidationError('尚未找到游戏配置文件。请先打开一次录像，或在“数据连接”中填写英雄联盟安装目录');
    }
    try{return await enableReplayApi(config.path);}
    catch{throw new ValidationError(`无法写入 ${config.path}，请确认文件没有设为只读后重试`);}
    finally{this.lastReplayDiagnostic=undefined;}
  }
  async replayDiagnostics(){
    const gamePath=this.get().settings.gamePath;
    const value=await (this.probes.diagnose??diagnoseReplay)(this.request,gamePath);
    this.lastReplayDiagnostic=value.status==='ready'?undefined:{gamePath,at:(this.probes.now??Date.now)(),value};
    return value;
  }
  private async pollReplay(){const generation=this.samplingGeneration;if(this.replayWriting)return;const data=await this.request(2999,'/replay/playback');if(!validPlayback(data))throw new LocalApiError('Replay API 播放状态缺少 paused / time / speed，当前客户端响应不兼容','invalid-json',2999,'/replay/playback');if(generation!==this.samplingGeneration||this.replayWriting)return;this.sampleReplay(data);}
  private async replayFailure(error:unknown):Promise<Error>{
    if(!(error instanceof LocalApiError))return error instanceof Error?error:new Error('Replay API 连接失败');
    if(!['http','refused','timeout'].includes(error.kind))return error;
    const cached=this.lastReplayDiagnostic,playback=cached?.value.endpoints.find(e=>e.path==='/replay/playback');
    const diagnostic=cached&&cached.gamePath===this.get().settings.gamePath&&playback?.errorKind===error.kind&&playback.statusCode===error.statusCode
      &&(this.probes.now??Date.now)()-cached.at<60000?cached.value:await this.replayDiagnostics();
    const detail=diagnostic.status==='ready'?`Replay API 状态读取成功，但当前操作失败（${error.statusCode?`HTTP ${error.statusCode}`:error.message}）。请重新打开回放；若问题持续，检查当前版本是否支持此播放操作。`:diagnostic.detail;
    return new LocalApiError(detail,error.kind,error.port,error.endpoint,error.statusCode);
  }
  async replay(input:unknown,direct=false){if(this.replayWriting)throw new ValidationError('正在应用上一次回放操作');const view=programState(this.get());if(!direct&&this.get().mode==='live'&&['live','teamfight','gold-ranking','economy','ranking','draft','interview'].includes(view.programScene))throw new ValidationError('当前比赛来源正在播出，暂停、跳转和倍速已保护；请使用 OBS 回放片段');const p=record(input);const body:Json={};if(p.paused!==undefined){if(typeof p.paused!=='boolean')throw new ValidationError('paused 需为布尔值');body.paused=p.paused;}for(const k of ['speed','time']as const)if(p[k]!==undefined){const v=p[k];if(typeof v!=='number'||!Number.isFinite(v)||v<(k==='speed'?.1:0)||v>(k==='speed'?8:86400))throw new ValidationError('回放数值超出范围');body[k]=v;}if(!Object.keys(body).length)throw new ValidationError('需要提供播放控制参数');this.requested.add('replay');this.samplingGeneration++;this.replayWriting=true;if(body.time!==undefined)this.markSeek();try{const result=await this.request(2999,'/replay/playback',{method:'POST',body});if(body.time!==undefined)this.economy?.reset(false);const playback=validPlayback(result)?result:await this.request(2999,'/replay/playback');if(!validPlayback(playback))throw new LocalApiError('Replay API 播放状态缺少 paused / time / speed，当前客户端响应不兼容','invalid-json',2999,'/replay/playback');this.sampleReplay(playback,body.time!==undefined);return result;}catch(e){const reported=await this.replayFailure(e);this.status('replay','error',reported.message);throw reported;}finally{this.replayWriting=false;}}
  async obsScenes(){if(this.get().connections.obs.status!=='connected')throw new Error('请先连接 OBS WebSocket');const r=await this.obs.call('GetSceneList');return {scenes:r.scenes.map(s=>({sceneName:String(s.sceneName)})),currentProgramSceneName:r.currentProgramSceneName};}
  async obsScene(input:unknown){const p=record(input);const name=str(p.sceneName,200);const current=await this.obsScenes();if(!current.scenes.some(s=>s.sceneName===name))throw new ValidationError('OBS 场景不存在');await this.obs.call('SetCurrentProgramScene',{sceneName:name});return this.obsScenes();}
  async obsStreamStatus(){return this.broadcastOutput.status();}
  async obsSavedDestination(){return this.broadcastOutput.savedDestination();}
  async recordingFreeBytes(){return this.productionObs.freeBytes();}
  async obsStreamSettings(input:unknown){return this.engine?this.engine.exclusive(()=>this.broadcastOutput.configure(input)):this.broadcastOutput.configure(input);}
  async obsHud(input:unknown,overlayUrl:string){const result=await (this.engine?this.engine.exclusive(()=>this.broadcastOutput.addHud(input,overlayUrl)):this.broadcastOutput.addHud(input,overlayUrl));this.playerFeedsSignature='';this.playerFeedsRetry=undefined;await this.syncPlayerFeeds().catch(()=>{});return result;}
  async obsCameraDevices(){const result=await(this.engine?this.engine.exclusive(()=>this.broadcastOutput.cameraDevices()):this.broadcastOutput.cameraDevices());this.playerFeedsRetry=undefined;return result;}
  /** Called after overlay settings or a take; unchanged state performs no OBS RPCs. */
  private applyingProduction=false;
  async syncPlayerFeeds(force=false,target?:BroadcastState,exclusive=true,previousScene?:string):Promise<{applied:boolean;scenes?:string[];detail?:string}>{
    if(this.applyingProduction&&!target)return {applied:false,detail:'整体切入正在准备来源'};
    if(force)this.playerFeedsRetry=undefined;
    if(this.get().connections.obs.status!=='connected')return {applied:false,detail:'摄像头配置已保存，连接 OBS 引擎后自动应用'};
    const state=target??this.get();
    const program=programState(state);
    const live=state.programScene==='live'&&!state.production?.playingClipId, preview=state.previewScene==='live';
    const programLFrame=live&&program.overlay.lFrame===true, previewLFrame=preview&&state.overlay.lFrame===true;
    const programVisible=live&&showsPlayerFeeds(program.overlay)&&!program.gameClock?.awaitingLiveSample;
    const previewVisible=preview&&showsPlayerFeeds(state.overlay)&&!state.gameClock?.awaitingLiveSample;
    const activeFeeds=activePlayerFeedPair(program.overlay),previewFeeds=activePlayerFeedPair(state.overlay);
    const signature=JSON.stringify({gameCaptureSize:state.gameCaptureSize,feeds:(['blue','red']as const).map(side=>({side,mode:activeFeeds[side].mode,device:activeFeeds[side].cameraDeviceId})),previewFeeds,program:programVisible,preview:previewVisible,programLFrame,previewLFrame});
    if(signature===this.playerFeedsSignature)return {applied:true};
    if(this.playerFeedsRetry?.signature===signature&&Date.now()<this.playerFeedsRetry.after)return {applied:false,detail:this.playerFeedsRetry.detail};
    if(this.playerFeedsSync){await this.playerFeedsSync.catch(()=>{});return this.syncPlayerFeeds(force,target,exclusive,previousScene);}
    const feeds=structuredClone(activeFeeds);
    const apply=async()=>{
      if(target){const selected=[...(programVisible?Object.values(feeds):[]),...(previewVisible?Object.values(previewFeeds):[])].filter(f=>f.mode==='camera');if(selected.length){const available=await this.broadcastOutput.cameraDevices();if(selected.some(f=>!available.devices.some(d=>d.id===f.cameraDeviceId)))throw new ValidationError('预监或节目摄像头设备已不可用，请核对两路配置后 TAKE');}}
      const available=await this.obs.call('GetSceneList');
      const programName=available.scenes.some(scene=>scene.sceneName===engineScene)?engineScene:previousScene??available.currentProgramSceneName;
      const scenes=[{sceneName:programName,hudName:'RiftCast HUD',visible:programVisible,lFrame:programLFrame,gameCaptureSize:state.gameCaptureSize}];
      if(available.scenes.some(scene=>scene.sceneName===enginePreviewScene))scenes.push({sceneName:enginePreviewScene,hudName:'RiftCast 预监 HUD',visible:previewVisible,lFrame:previewLFrame,gameCaptureSize:state.gameCaptureSize});
      let result=await this.broadcastOutput.applyPlayerFeeds(programVisible?feeds:undefined,[scenes[0]]);if(scenes.length>1){const preview=await this.broadcastOutput.applyPlayerFeeds(previewVisible?previewFeeds:undefined,[scenes[1]]);if(!preview.applied)result=preview;}
      if(result.applied)this.playerFeedsSignature=signature;
      return result;
    };
    this.playerFeedsSync=this.engine&&exclusive?this.engine.exclusive(apply):apply();
    try{const result=await this.playerFeedsSync;this.playerFeedsRetry=result.applied?undefined:{signature,after:Date.now()+30000,detail:result.detail??'等待 OBS HUD 场景'};return result;}catch(error){const detail=error instanceof Error?error.message:'摄像头配置应用失败';this.playerFeedsRetry={signature,after:Date.now()+(/正在处理|正在启动/.test(detail)?1000:30000),detail};throw error;}finally{this.playerFeedsSync=undefined;}
  }
  private requireEngine(){if(!this.engine)throw new Error('输出引擎尚未初始化');return this.engine;}
  async obsEngineStatus(){const status=await this.requireEngine().status();const issues=status.performance?.issues??[];const s=this.get();if(JSON.stringify(s.production?.alerts?.filter(a=>a.category==='output'&&!a.resolvedAt).map(a=>a.text).sort()??[])!==JSON.stringify([...new Set(issues)].sort()))this.commit(s=>{updateAlerts(s,'output',issues);});return status;}
  async obsEngineStart(options?:{muteMic?:boolean}){const status=await this.requireEngine().start(options);this.playerFeedsSignature='';this.playerFeedsRetry=undefined;await this.syncPlayerFeeds().catch(()=>{});await this.restoreCustomProgram();return status;}
  async obsEngineMode(input:unknown){return this.requireEngine().setMode(input);}
  async obsEngineDestination(input:unknown){return this.requireEngine().setDestination(input);}
  async obsEngineInstallVirtualCamera(){const status=await this.requireEngine().installVirtualCamera();if(status.connected){this.playerFeedsSignature='';this.playerFeedsRetry=undefined;await this.syncPlayerFeeds().catch(()=>{});await this.restoreCustomProgram();}return status;}
  async obsEngineSetup(input:unknown){const before=(await this.requireEngine().status()).selection;const status=await this.requireEngine().setup(input);const after=status.selection;this.commit(s=>{const p=ensureProduction(s);if(before?.gameWindow!==after?.gameWindow)p.sourceEpoch=(p.sourceEpoch??0)+1;if(JSON.stringify([before?.micEnabled,before?.micDevice,before?.desktopDevice])!==JSON.stringify([after?.micEnabled,after?.micDevice,after?.desktopDevice]))p.audioEpoch=(p.audioEpoch??0)+1;});this.playerFeedsSignature='';this.playerFeedsRetry=undefined;this.cameraPreviewPrepared=false;await this.syncPlayerFeeds().catch(()=>{});return status;}
  async obsEnginePrepareCompanion(input:unknown = {}){return this.requireEngine().prepareCompanion(input);}
  async obsMusicImport(bytes:Buffer,name:string){const result=await this.requireEngine().importMusic(bytes,name);this.commit(s=>{const p=ensureProduction(s);p.audioEpoch=(p.audioEpoch??0)+1;});return result;}
  async obsMusicControl(input:unknown){const result=await this.requireEngine().musicControl(input);this.commit(s=>{const p=ensureProduction(s);p.audioEpoch=(p.audioEpoch??0)+1;});return result;}
  async obsEnginePreview(){return this.requireEngine().preview();}
  async obsEngineMonitor(input:unknown){if(record(input).kind==='preview'&&record(input).release===true){this.requireEngine().holdPreview(false);return {released:true};}if(record(input).kind==='preview')await this.syncCustomPreview();const result=await this.requireEngine().monitor(input);this.playerFeedsSignature='';this.playerFeedsRetry=undefined;await this.syncPlayerFeeds().catch(()=>{});if(record(input).kind==='preview'){this.requireEngine().holdPreview(true);this.cameraPreviewPrepared=true;}return result;}
  async restPreview(){await this.engine?.restPreview();}
  async obsEngineLiveFrame(kind:'preview'|'program'){if(kind==='preview')await this.syncCustomPreview();const frame=await this.requireEngine().liveFrame(kind);if(kind==='preview'&&!this.cameraPreviewPrepared){this.playerFeedsSignature='';this.playerFeedsRetry=undefined;await this.syncPlayerFeeds().catch(()=>{});this.cameraPreviewPrepared=true;}return frame;}
  private async restoreCustomProgram(){
    if(!this.get().programScene.startsWith('custom:'))return;
    try{await this.productionApply();this.commit(s=>{const p=ensureProduction(s);p.application={version:p.program?.version??p.configVersion,status:'applied',at:new Date().toISOString(),detail:'自定义节目已恢复，请核对窗口与声音'};});}
    catch(error){this.commit(s=>{const p=ensureProduction(s);p.application={version:p.program?.version??p.configVersion,status:'failed',at:new Date().toISOString(),detail:error instanceof Error?error.message:'自定义节目恢复失败，请核对来源后 TAKE'};});}
  }
  async customSourceChoices(){return this.requireEngine().exclusive(()=>this.customScenes!.choices());}
  private async syncCustomPreview(){
    if(this.customPreviewSync)return this.customPreviewSync;
    this.customPreviewSync=this.prepareCustomPreview();
    try{await this.customPreviewSync;}finally{this.customPreviewSync=undefined;}
  }
  private async prepareCustomPreview(){
    const state=this.get(), custom=state.customScenes?.find(s=>s.id===state.previewScene),engine=this.requireEngine();
    if(this.applyingProduction)return;
    if(custom){await engine.exclusive(async()=>{
      if(!this.customPreviewActive)this.customPreviousPreview=(await this.obs.call('GetStudioModeEnabled')).studioModeEnabled?(await this.obs.call('GetCurrentPreviewScene')).sceneName:(await this.obs.call('GetCurrentProgramScene')).sceneName;
      if(!(await this.obs.call('GetStudioModeEnabled')).studioModeEnabled)await this.obs.call('SetStudioModeEnabled',{studioModeEnabled:true});
      const name=await this.customScenes!.prepare(custom,state,'preview');
      if((await this.obs.call('GetCurrentPreviewScene')).sceneName!==name)await this.obs.call('SetCurrentPreviewScene',{sceneName:name});
      engine.setCustomPreview(name);this.customPreviewActive=true;
      await this.customScenes!.cleanup().catch(()=>{});
    });}else if(this.customPreviewActive){
      if(engine.mode==='external'&&this.customPreviousPreview)await engine.exclusive(()=>this.obs.call('SetCurrentPreviewScene',{sceneName:this.customPreviousPreview!}));
      engine.setCustomPreview(undefined);this.customPreviewActive=false;
      // Native projectors do not request JPEG frames, so restore the built-in bus here too.
      if(engine.mode==='embedded')await engine.monitor({kind:'preview',open:false});
    }
  }
  async obsEngineOutput(input:unknown){const op=record(input).action;const engine=this.requireEngine();const before=this.get();const status=await engine.output(input);await this.productionObs.recordingChanged(String(op),before,engine.recordingPath);return status;}
  private lastCameraHealthAt=0;
  async productionStatus(){
    const view=programState(this.get()), feeds=activePlayerFeedPair(view.overlay);
    if(this.get().programScene==='live'&&showsPlayerFeeds(view.overlay)&&Object.values(feeds).some(f=>f.mode==='camera')&&Date.now()-this.lastCameraHealthAt>10000){
      this.lastCameraHealthAt=Date.now();
      const available=await this.obsCameraDevices().catch(()=>undefined);
      if(available){const missing=(['blue','red']as const).filter(side=>feeds[side].mode==='camera'&&!available.devices.some(d=>d.id===feeds[side].cameraDeviceId));
        if(missing.length){this.commit(s=>{const p=ensureProduction(s);if(!p.program)return;const pairs=playerFeedPairs(p.program.overlay),index=playerFeedControl(p.program.overlay).activeIndex;
          for(const side of missing){const fallback=resolvedPlayerFeed(programState(s),side);pairs[index][side]={...pairs[index][side],mode:fallback.imageUrl?'image':'off',imageUrl:fallback.imageUrl};}
          p.program.overlay.playerFeedPairs=pairs;p.application={version:p.program.version,status:'failed',detail:'选手摄像头已断开，已撤下窗口或使用照片；连接设备后重新 TAKE 重试',at:new Date().toISOString()};
        });await this.syncPlayerFeeds(true);}
      }
    }
    const status=await this.productionObs.status();const issues:string[]=[];
    if(status.disk.freeBytes!==undefined&&status.disk.freeBytes<5*1024**3)issues.push('磁盘余量不足 5 GB，请核对录像文件并在停播窗口切换路径');
    for(const bus of status.audio)if('muted' in bus&&bus.available&&!bus.muted&&bus.meterAvailable){if((bus.peakDb??-96)> -1)issues.push(`${bus.name} 接近削波，请降低音量`);if((bus.silentSeconds??0)>=10)issues.push(`${bus.name} 连续 10 秒未取得有效声音，请回听确认`);}
    if(this.get().production?.application?.status==='failed')issues.push(this.get().production!.application!.detail);
    if(JSON.stringify(this.get().production?.alerts?.filter(a=>a.category==='sources'&&!a.resolvedAt).map(a=>a.text).sort()??[])!==JSON.stringify([...new Set(issues)].sort()))this.commit(s=>{updateAlerts(s,'sources',issues);});
    return { ...status, music: await this.engine?.music.status(), companionAudio: this.engine?.mode === 'embedded' ? await this.engine.companionAudio.status(true) : undefined, audioManaged: this.engine?.companionAudio.managing ?? false };
  }
  private teamObs = new ObsCollaboration((name, data) => this.obs.call(name, data));
  async collaborationSource(url?:string,kind:'game'|'program'='game',ready?:()=>Promise<void>,audio=false){return this.requireEngine().exclusive(()=>this.teamObs.select(url,kind,ready,audio));}
  async productionControl(input:unknown){return this.requireEngine().exclusive(()=>this.productionObs.control(input));}
  /** The caller publishes the accepted programme at the actual transition point. */
  async productionTransition(config:TransitionConfig,source:BroadcastState,publish:()=>void|Promise<void>){
    const engine=this.requireEngine(),p=source.production;
    if(!p||!this.transitionDataDir)throw new ValidationError('输出引擎尚未初始化');
    if(this.applyingProduction)throw new ValidationError('上一次节目切入仍在处理中');
    if(p.playingClipId)throw new ValidationError('请先结束回放片段，再切换节目图形');
    this.applyingProduction=true;
    try{
      if(this.customPreviewSync)await this.customPreviewSync.catch(()=>{});
      if(this.playerFeedsSync)await this.playerFeedsSync.catch(()=>{});
      await engine.setPreviewCadence(p.dynamicPreview?30:1);
      const receipt=await engine.exclusive(async()=>{
        const previous=(await this.obs.call('GetCurrentProgramScene')).sceneName;
        const result=await this.broadcastOutput.transition(config,this.transitionDataDir,{publish,prepare:async()=>{
          const feeds=await this.syncPlayerFeeds(true,source,false,previous);if(!feeds.applied)throw new Error(feeds.detail??'摄像头来源尚未应用');
          const view=programState(source),custom=view.customScenes?.find(s=>s.id===source.programScene);
          if(source.programScene.startsWith('custom:')){
            if(!custom||!this.customScenes)throw new ValidationError('自定义场景不可用');
            const name=await this.customScenes.prepare(custom,view,'program');
            if(!previous.startsWith('RiftCast 自定义 '))this.customPreviousProgram=previous;
            return name;
          }
          const scenes=await this.obs.call('GetSceneList');
          const target=engine.mode==='external'?this.customPreviousProgram??(scenes.scenes.some(s=>s.sceneName===engineScene)?engineScene:previous):engineScene;
          if(!target||!scenes.scenes.some(s=>s.sceneName===target)||target.startsWith('RiftCast 转场 ')||['RiftCast 回放','RiftCast 应急'].includes(target))throw new ValidationError('比赛来源场景待确认');
          return target;
        }});
        if(result.published&&result.targetScene)await this.productionObs.returnLive(result.targetScene).catch(()=>{});
        await this.customScenes?.cleanup().catch(()=>{});
        return result;
      });
      if(receipt.published)await this.productionObs.recordingSegment(source);
      return receipt;
    }finally{this.applyingProduction=false;}
  }
  async productionApply(switchScene=true,source=this.get()){
    const engine=this.requireEngine(),p=source.production;if(!p)return;
    this.applyingProduction=true;
    try{if(this.customPreviewSync)await this.customPreviewSync.catch(()=>{});await engine.setPreviewCadence(p.dynamicPreview?30:1);const result=await this.syncPlayerFeeds(true,source);if(!result.applied)throw new Error(result.detail??'摄像头来源尚未应用');if(switchScene&&!p.playingClipId)await engine.exclusive(async()=>{
      const view=programState(source),custom=view.customScenes?.find(s=>s.id===source.programScene);
      if(source.programScene.startsWith('custom:')){
        if(!custom||!this.customScenes)throw new ValidationError('自定义场景不可用');
        const previous=(await this.obs.call('GetCurrentProgramScene')).sceneName;
        const name=await this.customScenes.prepare(custom,view,'program');
        if(!previous.startsWith('RiftCast 自定义 '))this.customPreviousProgram=previous;
        try{await this.productionObs.returnLive(name);}
        catch(error){await this.obs.call('SetCurrentProgramScene',{sceneName:previous}).catch(()=>{});throw error;}
      }else await this.productionObs.returnLive(engine.mode==='external'?this.customPreviousProgram:undefined);
      await this.customScenes?.cleanup().catch(()=>{});
    });await this.productionObs.recordingSegment(source);}
    finally{this.applyingProduction=false;}
  }
  private productionTickPending=false;
  async productionTick(){if(this.productionTickPending||this.get().connections.obs.status!=='connected')return;this.productionTickPending=true;try{await this.syncCustomPreview().catch(()=>{});if(!this.applyingProduction)await this.requireEngine().exclusive(()=>this.productionObs.tick());}finally{this.productionTickPending=false;}}
  async close(){await this.archives?.close();await this.observer.close();if(this.engine)await this.engine.close();else await this.obs.disconnect().catch(()=>{});}
}
