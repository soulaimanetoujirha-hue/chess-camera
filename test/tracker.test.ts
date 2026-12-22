import { expect, test } from 'vitest';
import { sans, Table } from './play';

test('ignores exposure changes and a hand hovering over the board', () => {
  const t = new Table();
  expect(t.watch(2, 0.85)).toEqual([]);
  t.sim.hand = { x: 3, y: 4 };
  expect(sans(t.watch(3)).filter(k => k !== 'partial')).toEqual([]);
  t.sim.hand = null;
  t.watch(1.5);
  expect(sans(t.move('Nf3'))).toEqual(['Nf3']);
});

test('waits while a capture or castling is only half done', () => {
  const t = new Table();
  for (const m of ['e4', 'd5']) t.move(m);
  t.sim.remove('d5');
  expect(new Set(sans(t.watch(2)))).toEqual(new Set(['partial']));
  expect(sans(t.move('exd5'))).toContain('exd5');

  for (const m of ['Nf6', 'Nf3', 'g6', 'Bc4', 'Bg7']) t.move(m);
  t.sim.remove('e1');
  t.sim.put('g1', 'k', 'w');
  expect(new Set(sans(t.watch(2)))).toEqual(new Set(['partial']));
  expect(sans(t.move('O-O'))).toContain('O-O');
}, 60_000);

test('notices a move being taken back', () => {
  const t = new Table();
  t.move('e4');
  t.move('e5');
  t.real.undo();
  t.sim.set(t.real);
  expect(sans(t.watch(2.5))).toEqual(['takeback']);
  expect(sans(t.move('c5'))).toEqual(['c5']);
}, 30_000);

test('undo button: pieces go back, then the next move is read normally', () => {
  const t = new Table();
  t.move('e4');
  t.tracker.undo();
  t.sim.hand = { x: 9, y: 6 }; // reaching for the phone
  t.watch(0.4);
  t.sim.hand = null;
  expect(t.watch(3)).toEqual([]); // still e4 on the board, but not replayed
  t.real.undo();
  t.sim.hand = { x: 4, y: 4 };
  t.watch(0.4);
  t.sim.hand = null;
  t.sim.set(t.real);
  expect(t.watch(2)).toEqual([]);
  expect(sans(t.move('d4'))).toEqual(['d4']);
}, 30_000);

test('a wrong move can be corrected without touching the board', () => {
  const t = new Table();
  t.move('e4');
  t.tracker.correct({ from: 'e2', to: 'e3' });
  expect(t.tracker.chess.history()).toEqual(['e3']);
  expect(t.watch(2)).toEqual([]);
}, 30_000);

test('asks which piece a pawn became', () => {
  const t = new Table();
  for (const m of ['h4', 'g5', 'hxg5', 'h6', 'gxh6', 'a6', 'h7', 'a5']) expect(sans(t.move(m))).toEqual([m]);
  const seen = t.move('hxg8=N');
  const last = seen.at(-1)!;
  expect(last.kind).toBe('promotion');
  if (last.kind !== 'promotion') return;
  expect(last.options.map(m => m.promotion).sort()).toEqual(['b', 'n', 'q', 'r']);
  t.tracker.play(last.options.find(m => m.promotion === 'n')!);
  expect(t.tracker.chess.fen()).toBe(t.real.fen());
  expect(sans(t.move('Rxg8'))).toEqual(['Rxg8']);
}, 60_000);

test('keeps the game when the corners are set again mid-game', () => {
  const t = new Table();
  t.move('e4');
  t.tracker.calibrate(t.sim.corners(2), 480, 360);
  t.watch(1.5);
  expect(sans(t.move('c5'))).toEqual(['c5']);
}, 30_000);

test('straightening a piece is not a move and does not spoil the next one', () => {
  const t = new Table({ slop: 0.15 });
  for (const [sq, type] of [['g1', 'n'], ['d2', 'p']] as const) {
    t.sim.remove(sq);
    t.sim.put(sq, type, 'w');
  }
  expect(sans(t.watch(2)).filter(k => k !== 'partial')).toEqual([]);
  expect(sans(t.move('e4')).filter(k => k !== 'partial')).toEqual(['e4']);
}, 30_000);

test.each([[4.12, 4.08], [3.8, 4.15]])('recovers when the phone is bumped (now aiming at %f, %f)', (x, y) => {
  const t = new Table();
  t.move('e4');
  t.sim.aim(30.3, 0.4, x, y);
  t.watch(3);
  for (const san of ['e5', 'Nf3']) expect(sans(t.move(san))).toEqual([san]);
}, 30_000);
