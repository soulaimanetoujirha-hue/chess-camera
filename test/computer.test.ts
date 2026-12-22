import { expect, test } from 'vitest';
import { sans, Table } from './play';

const pick = (t: Table, san: string) => t.tracker.chess.moves({ verbose: true }).find(m => m.san === san)!;

test('only accepts the move the player was asked to make for the computer', () => {
  const t = new Table();
  t.move('e4');
  t.tracker.expect(pick(t, 'e5'));
  const wrong = t.move('d5');
  expect(new Set(sans(wrong))).toEqual(new Set(['different']));
  expect(t.tracker.chess.history()).toEqual(['e4']);
  t.real.undo();
  expect(sans(t.move('e5')).filter(k => k !== 'partial')).toEqual(['e5']);
  expect(sans(t.move('Nf3'))).toEqual(['Nf3']);
}, 30_000);

test('plays the asked-for promotion without a question', () => {
  const t = new Table();
  for (const m of ['h4', 'g5', 'hxg5', 'h6', 'gxh6', 'a6', 'h7', 'a5']) t.move(m);
  t.tracker.expect(pick(t, 'hxg8=N'));
  expect(sans(t.move('hxg8=N'))).toEqual(['hxg8=N']);
}, 30_000);

test('undoing two moves survives putting the pieces back one at a time', () => {
  const t = new Table();
  for (const m of ['e4', 'e5', 'Nf3', 'Nc6']) t.move(m);
  t.tracker.undo();
  t.tracker.undo();
  for (let i = 0; i < 2; i++) {
    t.real.undo();
    t.sim.hand = { x: 4, y: 4 };
    t.watch(0.4);
    t.sim.hand = null;
    t.sim.set(t.real);
    expect(sans(t.watch(2.2))).toEqual([]);
  }
  expect(t.tracker.waiting).toBe(false);
  expect(sans(t.move('d4'))).toEqual(['d4']);
}, 30_000);
