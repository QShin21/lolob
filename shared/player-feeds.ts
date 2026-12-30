import type { BroadcastState, OverlaySettings, PlayerFeedControl, PlayerFeedPair, PlayerFeedSettings, Side } from './types';
import { bottomPlayers } from '../server/bottom-scoreboard';

export const playerFeedRoles = ['上单', '打野', '中单', '下路', '辅助'] as const;
export const playerFeedInterval = 5000;
export const emptyPlayerFeed = (): PlayerFeedSettings => ({ mode: 'image', imageUrl: '', cameraDeviceId: '', label: '' });

export const feedsStillStaged = '节目中的选手画面栏已关闭；待播仍为开启，如需保持关闭请先关掉待播开关';

/** Upgrade the original two panels to the jungle slot without losing their settings. */
export function playerFeedPairs(overlay: OverlaySettings): PlayerFeedPair[] {
  return playerFeedRoles.map((_, index) => ({
    blue: { ...emptyPlayerFeed(), ...(overlay.playerFeedPairs?.[index]?.blue ?? (index === 1 ? overlay.playerFeeds?.blue : undefined)) },
    red: { ...emptyPlayerFeed(), ...(overlay.playerFeedPairs?.[index]?.red ?? (index === 1 ? overlay.playerFeeds?.red : undefined)) },
  }));
}
export function playerFeedControl(overlay: OverlaySettings): PlayerFeedControl {
  const value = overlay.playerFeedControl;
  return { mode: value?.mode === 'auto' ? 'auto' : 'manual', activeIndex: Number.isInteger(value?.activeIndex) && value!.activeIndex >= 0 && value!.activeIndex < 5 ? value!.activeIndex : 1,
    ...(Number.isFinite(value?.nextSwitchAt) ? { nextSwitchAt: value!.nextSwitchAt } : {}) };
}
export function activePlayerFeedPair(overlay: OverlaySettings): PlayerFeedPair {
  return playerFeedPairs(overlay)[playerFeedControl(overlay).activeIndex];
}
export function resolvedPlayerFeed(state: BroadcastState, side: Side, index = playerFeedControl(state.overlay).activeIndex): PlayerFeedSettings {
  const feed = playerFeedPairs(state.overlay)[index][side];
  const player = bottomPlayers(state, side)[index];
  const team = state.teams.find(team => team.id === state.match[`${side}TeamId`]);
  const member = team?.players.find(member => player?.name && member.name === player.name) ?? team?.players.find(member => member.role === playerFeedRoles[index]);
  return { ...feed, label: feed.label || player?.name || member?.name || '', imageUrl: feed.imageUrl || player?.portrait || member?.portrait || '' };
}
/** The camera sources behind the browser must follow the same on/off
 * decision as the image frames and the five-row scoreboard. */
export function showsPlayerStrip(overlay: OverlaySettings) {
  return !overlay.lFrame && (overlay.analysisMode ?? 'off') === 'off' && (overlay.combatReviewMode ?? 'off') === 'off';
}

/** The column is off unless a director turned it on. Its five material pairs are kept. */
export function showsPlayerFeeds(overlay: OverlaySettings) {
  return overlay.playerFeedsEnabled === true && showsPlayerStrip(overlay);
}
/** One side with a picture or a camera is enough for a pair to go on air. */
export function pairHasPicture(state: BroadcastState, index = playerFeedControl(state.overlay).activeIndex) {
  return (['blue', 'red'] as const).some(side => {
    const feed = resolvedPlayerFeed(state, side, index);
    return feed.mode === 'camera' || feed.mode === 'image' && !!feed.imageUrl;
  });
}
/** With an empty pair the programme looks as if the column were off. */
export const hasPlayerFeeds = (state: BroadcastState) => showsPlayerFeeds(state.overlay) && pairHasPicture(state);
/** Rotation skips empty pairs, so the table does not change width every five seconds. */
function nextPair(state: BroadcastState, overlay: OverlaySettings, from: number) {
  const view = { ...state, overlay };
  for (let step = 1; step <= 5; step++) if (pairHasPicture(view, (from + step) % 5)) return (from + step) % 5;
  return (from + 1) % 5;
}

/** Match pause does not stop player pictures. Each bus follows its own scene. */
export function playerFeedHoldReason(state: BroadcastState, bus: 'preview' | 'program'): string {
  if (state.production?.feedHold) return '人工保持';
  if (bus === 'program' && state.production?.playingClipId) return '回放播出';
  const scene = bus === 'preview' ? state.previewScene : state.programScene;
  if (scene === 'teamfight') return '团战视图无选手画面';
  const overlay = bus === 'program' ? state.production?.program?.overlay ?? state.overlay : state.overlay;
  if (overlay.playerFeedsEnabled !== true) return '选手画面栏已关闭';
  return scene === 'live' && showsPlayerStrip(overlay) ? '' : '当前场景无选手画面';
}
export function tickPlayerFeeds(state: BroadcastState, now = Date.now()): boolean {
  const buses=[{overlay:state.overlay,control:state.overlay.playerFeedControl,hold:playerFeedHoldReason(state,'preview')},
    {overlay:state.production?.program?.overlay,control:state.production?.program?.overlay.playerFeedControl,hold:playerFeedHoldReason(state,'program')}];
  let changed=false;
  for(const {overlay,control,hold} of buses){
    if(!control||control.mode!=='auto')continue;
    if(hold){if(control.nextSwitchAt!==undefined){delete control.nextSwitchAt;changed=true;}continue;}
    if(control.nextSwitchAt===undefined){control.nextSwitchAt=now+playerFeedInterval;changed=true;continue;}
    if(now>=control.nextSwitchAt){control.activeIndex=nextPair(overlay===state.overlay?state:{...state,...state.production!.program!},overlay!,control.activeIndex);control.nextSwitchAt=now+playerFeedInterval;changed=true;}
  }
  return changed;
}
