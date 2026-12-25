import type { BroadcastState, Scene } from './types';
import { checkValid, productionKey } from './production';
import { currentGameResult } from './game-results';

/** off: nothing moves. prepare: only the preview follows the match. take: the programme follows too. */
export type DirectorMode = 'off' | 'prepare' | 'take';
export interface AutomationSettings {
  director: DirectorMode;
  /** Advance the series when the client opens the next champion select after a decided game. */
  nextGame: boolean;
  /** Record machine-verifiable match-day checks; listening and platform checks stay human. */
  checks: boolean;
}
export const directorModes = ['off', 'prepare', 'take'] as const;
export const AUTOMATION_OFF: AutomationSettings = { director: 'off', nextGame: false, checks: false };
/** Going on air by itself is never a default: a person has to choose `take`. */
export const AUTOMATION_DEFAULT: AutomationSettings = { director: 'prepare', nextGame: true, checks: true };
export const automation = (s: BroadcastState): AutomationSettings => ({ ...AUTOMATION_OFF, ...s.production?.automation });

/** Teams may change sides between games. Someone, or at least three accounts per team, has to settle that before anything goes on air by itself. */
export function sidesConfirmed(s: BroadcastState): boolean {
  const p = s.production, key = productionKey(s);
  return s.match.game <= 1 || p?.sidesFor === key || p?.program?.key === key && ['draft', 'lineup', 'live'].includes(s.programScene) || checkValid(s, 'identity') && p?.checks.identity?.actor !== '系统自动核对';
}
export interface DirectorTarget { key: string; scene: Scene; label: string }
const recent = (at: string | undefined, now: number, limit = 10000) => {
  const age = now - Date.parse(at ?? '');
  return Number.isFinite(age) && age >= -1000 && age <= limit;
};
/** The one picture the current stage of the match calls for; null while the evidence is incomplete. */
export function directorTarget(s: BroadcastState, now = Date.now()): DirectorTarget | null {
  if (s.replayReview) return null;
  const target = (scene: Scene, label: string) => ({ key: `${productionKey(s)}:${scene}`, scene, label });
  if (currentGameResult(s)) return target('postgame', '本局结束');
  if (s.phase === 'draft') return target('draft', 'BP 开始');
  if (s.awaitingNextGame) return null;
  const entry = s.production?.entry;
  if (s.phase === 'live' && (entry === 'verify' || entry === 'live') && s.gameTime > 0 && s.players.some(p => p.statsAvailable !== false)
    && s.connections.live.status === 'connected' && recent(s.connections.live.updatedAt, now)) return target('live', '比赛开始');
  // Game time means the match already started: a feed that drops out keeps its picture.
  if (entry === 'loading' && !(s.gameTime > 0) && s.players.length === 10 && s.players.every(p => p.championId)) return target('lineup', '阵容已锁定');
  return null;
}

/** Seconds a stage must hold before the programme follows. The end of a game keeps its last picture briefly. */
const settle: Partial<Record<Scene, number>> = { draft: 2000, lineup: 2000, live: 3000, postgame: 6000 };
export interface DirectorStep extends DirectorTarget { action: 'prepare' | 'take' }

/** Acts once per stage. A person who picks another picture during a stage keeps it until the next stage. */
export class AutoDirector {
  private stage?: { key: string; since: number; programme: Scene; preview: Scene; prepared: boolean; done: boolean; resumed: boolean };
  private started = false;
  private touchedAt?: number;
  private playing?: string;
  /** A person picked a picture or went on air: the running stage is theirs, and a stage about to begin waits. */
  touched(now = Date.now()) { this.touchedAt = now; if (this.stage) this.stage.done = true; }
  observe(s: BroadcastState, now = Date.now()): DirectorStep | null {
    const { director } = automation(s), target = directorTarget(s, now), first = !this.started, game = productionKey(s);
    // Until a stage or an idle client has been seen, whatever appears first may have been running before this start.
    if (target || s.connections.lcu.status === 'connected' && s.production?.entry === 'waiting') this.started = true;
    if (!target) return null;
    if (target.scene === 'live') this.playing = game;
    else if (target.scene === 'draft') this.playing = undefined;
    else if (target.scene === 'lineup' && this.playing === game) return null;
    if (this.stage?.key !== target.key) this.stage = { key: target.key, since: now, programme: s.programScene, preview: s.previewScene, prepared: false, done: first && this.touchedAt !== undefined && target.scene !== 'draft', resumed: first };
    const stage = this.stage;
    if (director === 'off' || stage.done) return null;
    const p = s.production;
    if (p?.pause || p?.playingClipId || p?.application?.status === 'requested') return null;
    // Someone already moved the programme during this stage: the stage belongs to them.
    if (s.programScene !== stage.programme) { stage.done = true; return null; }
    if (!stage.prepared) {
      if (this.touchedAt !== undefined && now - this.touchedAt < 5000) return null;
      stage.prepared = true;
      if (director === 'prepare') stage.done = true;
      if (s.previewScene !== target.scene) return { ...target, action: 'prepare' };
    }
    if (director === 'prepare') { stage.done = true; return null; }
    if (s.programScene === target.scene && p?.program?.key === productionKey(s)) { stage.done = true; return null; }
    // After a restart the stage was already running, so the preview waits for a person.
    // A preview that is neither the prepared picture nor the one it replaces was chosen by a person.
    if (stage.resumed || s.previewScene !== target.scene && s.previewScene !== stage.preview) { stage.done = true; return null; }
    if (now - stage.since < (settle[target.scene] ?? 2000)) return null;
    if (target.scene !== 'postgame' && !sidesConfirmed(s)) return null;
    stage.done = true;
    if (s.previewScene !== target.scene) return null;
    return { ...target, action: 'take' };
  }
}
