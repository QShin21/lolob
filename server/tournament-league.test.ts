import { test } from 'node:test';
import { completeTournament } from './tournament-fixture.test';

for (const size of [2, 3, 4, 5, 7, 8, 13, 16, 31]) {
  test(`round-robin: complete ${size} teams, no self matches, survives reload`, () => completeTournament('round-robin', size));
}
