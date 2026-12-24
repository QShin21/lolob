import type { Match } from './types';
import type { Tournament, TournamentSchedule } from './tournament-types';

export interface ScheduleSlot { matchId: string; scheduledAt: string; endsAt: string; venue: string; /** Expected to finish after the daily window. */ late?: true }
export interface SchedulePlan {
  slots: ScheduleSlot[];
  days: { /** YYYY-MM-DD in the schedule's own offset. */ date: string; matches: number; first: string; last: string }[];
}

export function defaultSchedule(utcOffset: number): TournamentSchedule {
  return { dayStart: '10:00', dayEnd: '22:00', utcOffset, venues: ['主舞台'], minutes: { BO1: 60, BO3: 150, BO5: 240, BO7: 330 }, restMinutes: 0 };
}

export function validateSchedule(_schedule: TournamentSchedule): void { throw new Error('not implemented'); }

/** Places open matches into daily windows. Never mutates its input. */
export function planSchedule(_event: Tournament, _matches: Match[], _options: { from: string; matchIds?: ReadonlySet<string>; schedule?: TournamentSchedule }): SchedulePlan { throw new Error('not implemented'); }
