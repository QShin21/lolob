import { test } from 'node:test';
import { completeTournament } from './tournament-fixture.test';

for (const size of [64]) {
  test(`round-robin: complete ${size} teams, no self matches, survives reload`, () => completeTournament('round-robin', size));
}
