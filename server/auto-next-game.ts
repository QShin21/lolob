import type { BroadcastState, DraftState } from '../shared/types';
import { currentGameResult, gameResultAwaitingTerminalSample } from '../shared/game-results';
import { ensureProduction } from '../shared/production';
import { automation } from '../shared/automation';
import { syncResultRecording } from './game-results';
import { advanceGame } from './state';
import { audit } from './production';

/** A new champion select after a decided game is the next game of the series. Anything ambiguous waits for a person. */
export function autoAdvanceGame(s: BroadcastState, client: { phase: string; gameId?: string; draft?: DraftState }, now = Date.now()): boolean {
  const result = currentGameResult(s), p = ensureProduction(s);
  if (!result?.winner || result.seriesComplete || client.phase !== 'ChampSelect' || !automation(s).nextGame) return false;
  if (p.draftMode !== 'auto' || s.replayReview || p.playingClipId || s.match.game >= 99) return false;
  // The phase alone proves nothing: the client has to hand out a readable selection that belongs to another game.
  if (!client.draft) return false;
  if (client.gameId ? client.gameId === result.sourceGameId : client.draft.locked) return false;
  // The client may still show the finished session for a moment.
  if (now - Date.parse(result.endedAt) < 15000) return false;
  if (gameResultAwaitingTerminalSample(result)) {
    // The finished game process is gone, so its last sample can no longer arrive. The record stays marked incomplete.
    result.terminalSampleAccepted = true;
    syncResultRecording(s, result);
    audit(s, 'production:accept-final', '系统', '客户端已开始下一局选人，沿用已保存的本局数据');
  }
  const finished = s.match.game;
  advanceGame(s);
  p.configVersion++;
  audit(s, 'next-game', '系统', `第 ${finished} 局胜方已确认，客户端已开始下一局选人`);
  return true;
}
