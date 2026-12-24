import type { BroadcastAction, BroadcastState, Match } from './types';
import type { AdjustCommand, ArrangeCommand, Tournament, TournamentEntry, TournamentWarning } from './tournament-types';

export interface EditContext { actor: string; at: string; newId: () => string }

/** Current holders of every place in the event, in seed order. Replaced teams give way to their successor. */
export function currentTeamIds(_event: Tournament): string[] { throw new Error('not implemented'); }
/** Every team the event refers to: entrants, successors and teams set by hand. */
export function referencedTeamIds(_event: Tournament, _matches: Match[]): string[] { throw new Error('not implemented'); }
/** The source now in force for a displayed side, after overrides and side swaps. */
export function sourceEntry(_match: Match, _side: 'blue' | 'red'): TournamentEntry { throw new Error('not implemented'); }
export const manuallyArranged = (match: Match): boolean => !!match.tournament?.override && !match.tournament.override.pinned;

/** Mutates the state passed in. Callers own cloning and the final advanceTournaments pass. */
export function arrangeTournament(_state: BroadcastState, _event: Tournament, _command: ArrangeCommand, _context: EditContext): void { throw new Error('not implemented'); }
export function adjustTournament(_state: BroadcastState, _event: Tournament, _command: AdjustCommand, _context: EditContext): void { throw new Error('not implemented'); }

/** Unusual but permitted situations in the event as it stands. */
export function arrangementWarnings(_state: BroadcastState, _event: Tournament): TournamentWarning[] { throw new Error('not implemented'); }

export interface ArrangementPreview {
  error?: string;
  changes: { matchId: string; title: string; kind: 'changed' | 'added' | 'removed'; before?: [string, string]; after?: [string, string] }[];
  /** Only warnings that the command introduces. */
  warnings: TournamentWarning[];
}
/** Runs the command on a private copy. Used by the interface before anything is sent. */
export function previewArrangement(_state: BroadcastState, _action: Extract<BroadcastAction, { type: 'arrange-tournament' | 'adjust-tournament' }>): ArrangementPreview { throw new Error('not implemented'); }
