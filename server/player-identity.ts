import type { BroadcastState } from '../shared/types';
import { playerFeedPairs } from '../shared/player-feeds';
import { resolveAutomaticSides } from '../shared/player-identity';
import { ensureProduction, preserveProgram, productionKey } from '../shared/production';
import { audit } from './production';

/** Call on a fresh, accepted live sample, before overwriting the prior roster. */
export function applyAutomaticSides(state:BroadcastState,rawPlayers:unknown){
  const result=resolveAutomaticSides(state,rawPlayers);
  if(result.status==='aligned')ensureProduction(state).sidesFor=productionKey(state);
  if(result.status!=='swap')return result;
  swapSides(state,'客户端名单',`${result.reason}（蓝 ${result.matches.blue} / 红 ${result.matches.red}）`);
  return result;
}
/** Exchange the staged sides while the programme keeps its last TAKE. Player pictures follow their team. */
export function swapSides(state:BroadcastState,actor:string,note:string){
  preserveProgram(state);
  const p=ensureProduction(state),{blueTeamId,redTeamId,blueScore,redScore}=state.match;
  Object.assign(state.match,{blueTeamId:redTeamId,redTeamId:blueTeamId,blueScore:p.scores[redTeamId]??redScore,redScore:p.scores[blueTeamId]??blueScore});
  state.overlay.playerFeedPairs=playerFeedPairs(state.overlay).map(pair=>({blue:pair.red,red:pair.blue}));
  if(state.overlay.playerFeeds)state.overlay.playerFeeds={blue:state.overlay.playerFeeds.red,red:state.overlay.playerFeeds.blue};
  p.assignments=[];p.checks={};p.configVersion++;p.sidesFor=productionKey(state);
  audit(state,'automatic-sides',actor,note);
}
