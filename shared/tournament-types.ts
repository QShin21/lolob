import type { Asset, Team } from './types';

export type TournamentFormat = 'single-elimination' | 'double-elimination' | 'round-robin' | 'groups-knockout' | 'swiss';
export type BestOf = 'BO1' | 'BO3' | 'BO5' | 'BO7';
export interface TournamentConfig {
  name: string;
  format: TournamentFormat;
  teamIds: string[];
  bestOf: BestOf;
  finalBestOf: BestOf;
  startAt: string;
  intervalMinutes: number;
  legs: 1 | 2;
  groupCount: number;
  advancePerGroup: number;
  swissRounds: number;
  grandFinalReset: boolean;
  /** Daily windows and parallel stages. Events without it keep the plain interval timetable. */
  schedule?: TournamentSchedule;
  /** Group index of each entry in teamIds. Omitted: snake order by seed. */
  grouping?: number[];
}
export interface TournamentSchedule {
  /** Local wall-clock times, HH:MM. An end at or before the start falls on the next day. */
  dayStart: string;
  dayEnd: string;
  /** Minutes east of UTC, so browser previews and the service agree on day boundaries. */
  utcOffset: number;
  venues: string[];
  minutes: Record<BestOf, number>;
  restMinutes: number;
}
export type TournamentEntry =
  | { kind: 'team'; teamId: string }
  | { kind: 'bye' }
  | { kind: 'winner' | 'loser'; matchId: string }
  | { kind: 'rank'; group: string; rank: number }
  | { kind: 'swiss'; round: number; slot: number };
export interface TournamentMatch {
  tournamentId: string;
  stage: 'knockout' | 'upper' | 'lower' | 'final' | 'reset' | 'league' | 'group' | 'swiss' | 'extra';
  round: number;
  order: number;
  group?: string;
  blue: TournamentEntry;
  red: TournamentEntry;
  state: 'waiting' | 'ready' | 'bye' | 'complete' | 'skipped';
  winnerTeamId?: string;
  loserTeamId?: string;
  resetOf?: string;
  pairingWarning?: string;
  /** Generated name without the event name. Missing on events saved before 2.2. */
  label?: string;
  /** Participants set by hand, in the same orientation as blue / red (before sidesSwapped). */
  override?: { blue?: TournamentEntry; red?: TournamentEntry; /** Frozen by the engine, not chosen by a person. */ pinned?: true; /** At least one side came from the draw, so the earlier rounds have to stay complete. */ drawn?: true };
  /** Added by hand. Only counting matches enter the standings. */
  extra?: { counts: boolean };
  /** Derived on every pass: the withdrawn team whose opponent advances. */
  walkoverTeamId?: string;
  /** The title stem is independent of the event name and the generated round. */
  customLabel?: string;
  venue?: string;
  note?: string;
  sidesSwapped?: boolean;
  manualResult?: { blue: number; red: number; reason: string; at: string; /** Side that forfeited. */ forfeit?: 'blue' | 'red' };
}
export interface TournamentAdjustments {
  /** The newcomer takes over every match the former team has not played. */
  replacements?: { from: string; to: string; at: string; reason: string }[];
  withdrawn?: { teamId: string; at: string; reason: string }[];
  points?: { id: string; teamId: string; points: number; at: string; reason: string }[];
  /** Order among teams level on points. */
  ranks?: { id: string; group?: string; teamIds: string[]; at: string; reason: string }[];
}
export interface TournamentEdit {
  id: string;
  at: string;
  actor: string;
  op: ArrangeCommand['op'] | AdjustCommand['op'];
  /** Readable before / after, with team names as they were at the time. */
  summary: string;
  reason?: string;
}
export type ArrangeCommand =
  | { op: 'pair'; matchId: string; /** Displayed side. null restores the rule. */ blue?: TournamentEntry | null; red?: TournamentEntry | null; exchange?: boolean; reason?: string }
  | { op: 'restore'; matchIds: string[]; reason?: string }
  | { op: 'groups'; groups: { id: string; teamIds: string[] }[]; reason?: string }
  | { op: 'add-match'; label: string; blue: TournamentEntry; red: TournamentEntry; format: BestOf; scheduledAt: string; venue?: string; counts: boolean; group?: string; reason: string }
  | { op: 'remove-match'; matchId: string; reason?: string }
  | { op: 'undo' };
export type AdjustCommand =
  | { op: 'replace-team'; teamId: string; withTeamId: string; reason: string }
  | { op: 'withdraw-team'; teamId: string; reason: string }
  | { op: 'reinstate-team'; teamId: string; reason: string }
  | { op: 'points'; teamId: string; points: number; reason: string }
  | { op: 'remove-points'; id: string; reason?: string }
  | { op: 'rank'; group?: string; teamIds: string[]; reason: string }
  | { op: 'clear-rank'; id: string; reason?: string };
export interface TournamentWarning {
  kind: 'duplicate' | 'idle' | 'rematch' | 'time' | 'late';
  text: string;
  matchId?: string;
  teamId?: string;
}
export interface Tournament {
  id: string;
  config: TournamentConfig;
  createdAt: string;
  archivedAt?: string;
  teams: Team[];
  groups: { id: string; teamIds: string[] }[];
  assetIds: string[];
  assets?: Asset[];
  status: 'scheduled' | 'live' | 'finished';
  championTeamId?: string;
  blockedReason?: string;
  /** Highest match number ever allocated, including deleted matches. */
  lastMatchNumber?: number;
  adjustments?: TournamentAdjustments;
  edits?: TournamentEdit[];
  /** Data needed to take back the latest edit. Opaque to the interface. */
  undo?: { editId: string; data: unknown };
  history: { at: string; matchId: string; reason: string; before?: [number, number]; after: [number, number]; cleared?: boolean; label?: string }[];
}
export interface TournamentBatch {
  matchIds: string[];
  startAt?: string;
  intervalMinutes?: number;
  shiftMinutes?: number;
  format?: BestOf;
  venue?: string;
}
export interface TournamentReflow {
  /** Nothing is placed before this moment. */
  from: string;
  /** Defaults to every open match. */
  matchIds?: string[];
  /** Saved to the event together with the new times. */
  schedule?: TournamentSchedule;
}
export interface Standing {
  teamId: string; rank: number; played: number; wins: number; losses: number;
  points: number; gameWins: number; gameLosses: number; buchholz: number; byes: number;
  /** Sum of manual point changes, already included in points. */
  adjustment?: number;
}
export type ArchiveSource = 'live' | 'eog' | 'details' | 'timeline';
export interface ArchiveReceipt {
  status: 'pending' | 'saved' | 'unavailable';
  attempts: number;
  capturedAt?: string;
  nextAttemptAt?: number;
  detail?: string;
  sha256?: string;
  bytes?: number;
}
export interface GameArchive {
  sources: Partial<Record<ArchiveSource, ArchiveReceipt>>;
}
