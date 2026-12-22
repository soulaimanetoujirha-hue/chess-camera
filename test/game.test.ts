import { expect, test } from 'vitest';
import { PLASTIC, WOOD } from './sim';
import { sans, Table } from './play';

// Castling both ways, en passant, captures, checks.
const GAME = 'e4 e6 e5 d5 exd6 Bxd6 Nf3 Nc6 Bb5 Bd7 O-O Qe7 d4 O-O-O Bxc6 Bxc6 Ne5 Bxe5 dxe5 Rxd1 Rxd1 Nh6'.split(' ');

test.concurrent.each([
  ['overhead, wood', { tilt: 5, around: 0, colors: WOOD }],
  ['tilted, wood, from the side', { tilt: 35, around: 80, colors: WOOD }],
  ['tilted, plastic, from Black', { tilt: 40, around: 170, colors: PLASTIC }],
])('follows a whole game: %s', (_, options) => {
  const table = new Table({ ...options, seed: 5 });
  for (const san of GAME) expect(sans(table.move(san))).toEqual([san]);
  expect(table.tracker.chess.fen()).toBe(table.real.fen());
}, 120_000);
