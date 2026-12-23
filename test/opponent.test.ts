import { Chess } from 'chess.js';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { describeTurn } from '../src/claude';
import { Engine } from '../src/engine';
import { judge, LEVELS, shortlist } from '../src/opponent';
import { processPort } from './engine-port';

let port: ReturnType<typeof processPort>;
let engine: Engine;
beforeAll(() => { port = processPort(); engine = new Engine(port); });
afterAll(() => port.stop());

test('finds mate in one and never offers anything else on hard', async () => {
  const fen = '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1';
  const lines = await engine.analyse(fen, LEVELS.hard.depth, LEVELS.hard.count);
  expect(lines[0]).toMatchObject({ mate: 1, score: 9999 });
  for (const l of shortlist(lines, 'hard')) expect(l.mate).toBeGreaterThan(0);
});

test('suggests only legal moves, best first, and answers overlapping requests in order', async () => {
  const fens = [new Chess().fen(), 'r3k2r/pppq1ppp/2npbn2/2b1p3/2B1P3/2NPBN2/PPPQ1PPP/R3K2R w KQkq - 0 1'];
  const all = await Promise.all(fens.map(f => engine.analyse(f, 8, 6)));
  all.forEach((lines, i) => {
    const legal = new Chess(fens[i]).moves({ verbose: true }).map(m => m.lan);
    expect(lines).toHaveLength(6);
    for (const l of lines) expect(legal).toContain(l.moves[0]);
    expect(lines.map(l => l.score)).toEqual([...lines.map(l => l.score)].sort((a, b) => b - a));
  });
});

test('copes with a single legal move and with none', async () => {
  const one = await engine.analyse('7k/8/8/8/8/8/r7/1r5K w - - 0 1', 8, 6);
  expect(shortlist(one, 'easy').length).toBe(new Chess('7k/8/8/8/8/8/r7/1r5K w - - 0 1').moves().length);
  expect(shortlist([], 'easy')).toEqual([]);
});

test('easy strays from the best move far more often than hard', async () => {
  const lines = await engine.analyse(new Chess().fen(), 8, 16);
  const mean = (level: 'easy' | 'hard') => {
    let s = 0;
    for (let i = 0; i < 400; i++) s += lines[0].score - shortlist(lines, level, 1)[0].score;
    return s / 400;
  };
  expect(mean('easy')).toBeGreaterThan(mean('hard') * 2);
});

test('spots a blunder and tells Claude about it', async () => {
  const chess = new Chess();
  for (const m of ['e4', 'e5', 'Qh5', 'Nc6']) chess.move(m);
  const before = await engine.analyse(chess.fen(), 10, 4);
  chess.move('Qxe5+'); // drops the queen
  const after = await engine.analyse(chess.fen(), 10, 4);
  const lost = judge(before, after);
  expect(lost).toBeGreaterThan(500);
  const text = describeTurn({ chess, options: shortlist(after, 'hard'), standing: after[0], lost, better: 'Bc4', talk: [{ who: 'player', text: 'watch this' }] });
  expect(text).toContain('Qxe5+, gave away about');
  expect(text).toContain('Bc4 was better');
  expect(text).toContain('- Nxe5');
  expect(text).toContain('Them: watch this');
  expect(text).toContain('1. e4 e5 2. Qh5 Nc6 3. Qxe5+');
});
