import { Chess } from 'chess.js';
import { describe, expect, test } from 'vitest';
import { hearings, parseCommand, parseCorrection, parseSpokenMove, soundsLikeMove } from '../src/spoken';
import { compare, gameFrom, rotate, rowsOf, toReading } from '../src/look';

const START = new Chess().fen();
const after = (...moves: string[]) => { const c = new Chess(); moves.forEach(m => c.move(m)); return c.fen(); };
const said = (text: string, fen = START) => parseSpokenMove(text, new Chess(fen))?.san ?? null;

describe('spoken moves', () => {
  test.each([
    ['e4', 'e4'], ['E 4.', 'e4'], ['e four', 'e4'], ['pawn to e4', 'e4'], ['I play e4', 'e4'], ['I move my pawn from e2 to e4', 'e4'],
    ['Knight f3', 'Nf3'], ['night to f3', 'Nf3'], ['knight goes to f three', 'Nf3'], ['Knight G1 to F3', 'Nf3'], ['horse to c3', 'Nc3'],
    ['he four', 'e4'], ['before', 'b4'], ['d for', 'd4'], ['okay so I will play knight to f3', 'Nf3'],
  ])('%s', (text, san) => expect(said(text)).toBe(san));

  test('captures, castling, promotion', () => {
    const scotch = after('e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6');
    expect(said('bishop takes knight', scotch)).toBe('Bxc6');
    expect(said('bishop takes on c6', scotch)).toBe('Bxc6');
    expect(said('castle', scotch)).toBe('O-O');
    expect(said('I castle king side', scotch)).toBe('O-O');
    expect(said('castle queenside', scotch)).toBeNull();
    expect(said('e takes d5', after('e4', 'd5'))).toBe('exd5');
    expect(said('pawn takes pawn', after('e4', 'd5'))).toBe('exd5');
    const seventh = '8/4P1k1/8/8/8/8/8/4K3 w - - 0 1';
    expect(said('e8', seventh)).toBe('e8=Q');
    expect(said('e8 promote to knight', seventh)).toBe('e8=N+');
  });

  test('two knights: asks unless told which', () => {
    const fen = '4k3/8/8/8/8/2N3N1/8/4K3 w - - 0 1';
    expect(said('knight e4', fen)).toBeNull();
    expect(said('knight c e4', fen)).toBe('Nce4');
    expect(said('knight from g3 to e4', fen)).toBe('Nge4');
  });

  test.each(['should I play e4', 'what about knight f3', 'why did you play e5', 'knight', 'hello there', 'king to e5', 'I like the queen'])(
    'not a move: %s', text => expect(said(text)).toBeNull());

  test('every legal move is understood in plain words, or not at all, in played-out games', () => {
    const names = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
    let seed = 7;
    const chess = new Chess();
    let understood = 0, total = 0;
    for (let i = 0; i < 25; i++) {
      if (chess.isGameOver()) chess.reset();
      const moves = chess.moves({ verbose: true });
      for (const m of moves) {
        const promo = m.promotion ? ` promote to ${names[m.promotion]}` : '';
        // Naming both squares must always work.
        expect(parseSpokenMove(`${names[m.piece]} from ${m.from} to ${m.to}${promo}`, chess)?.lan).toBe(m.lan);
        const short = parseSpokenMove(`${names[m.piece]} ${m.captured ? 'takes ' : ''}${m.to}${promo}`, chess);
        total++;
        if (short) { understood++; expect(short.piece + short.to).toBe(m.piece + m.to); }
      }
      seed = (seed * 16807) % 2147483647;
      chess.move(moves[seed % moves.length]);
    }
    expect(understood / total).toBeGreaterThan(0.9);
  }, 30_000);
});

test('orders', () => {
  expect(parseCommand('take that back please')).toEqual({ kind: 'undo' });
  expect(parseCommand('Undo.')).toEqual({ kind: 'undo' });
  expect(parseCommand('new game, I want black')).toEqual({ kind: 'new', side: 'b' });
  expect(parseCommand('I want to play black')).toEqual({ kind: 'new', side: 'b' });
  expect(parseCommand('can you play harder')).toEqual({ kind: 'level', change: 1 });
  expect(parseCommand('hard')).toEqual({ kind: 'level', level: 'hard' });
  expect(parseCommand('say that again')).toEqual({ kind: 'repeat' });
  expect(parseCommand('why did you move the black bishop')).toBeNull();
  expect(parseCommand('bishop takes knight')).toBeNull();
  expect(soundsLikeMove('knight at tree')).toBe(true);
  expect(soundsLikeMove('nice weather today is it')).toBe(false);
});

describe('photos', () => {
  const game = () => { const c = new Chess(); ['e4', 'e5', 'Nf3', 'Nc6'].forEach(m => c.move(m)); return c; };
  const shown = (san?: string) => { const c = game(); if (san) c.move(san); return rowsOf(c); };
  const spoil = (rows: string[], ...edits: [number, number, string][]) => rows.map((r, i) => [...r].map((x, j) => edits.find(e => e[0] === i && e[1] === j)?.[2] ?? x).join(''));

  test('finds the move from any side', () => {
    let rows = shown('Bb5');
    for (let i = 0; i < 4; i++) {
      expect(compare(rows, game())).toMatchObject({ kind: 'move', move: { san: 'Bb5' } });
      rows = rotate(rows);
    }
    expect(compare(shown(), game())).toEqual({ kind: 'same' });
  });

  test('survives a few misread squares', () => {
    const rows = spoil(shown('Bb5'), [0, 3, 'k'], [0, 4, 'q'], [6, 0, 'B'], [1, 7, '.']);
    expect(compare(rows, game())).toMatchObject({ kind: 'move', move: { san: 'Bb5' } });
  });

  test('admits when it cannot tell', () => {
    // The bishop left f1 but its new square was missed.
    const rows = spoil(shown(), [7, 5, '.']);
    expect(compare(rows, game()).kind).toBe('unclear');
  });

  test('a different position can become a new game', () => {
    const c = new Chess('r3k2r/8/8/3q4/8/8/8/R3K2R w KQkq - 0 1');
    expect(compare(rowsOf(c), game())).toEqual({ kind: 'other' });
    expect(gameFrom(rowsOf(c), 'bottom', 'w')?.fen()).toBe(c.fen());
    expect(gameFrom(rotate(rotate(rowsOf(c))), 'top', 'w')?.fen()).toBe(c.fen());
    expect(gameFrom(rotate(rowsOf(c)), 'left', 'w')?.fen()).toBe(c.fen());
    expect(gameFrom(rotate(rotate(rotate(rowsOf(c)))), 'right', 'w')?.fen()).toBe(c.fen());
    expect(gameFrom(Array(8).fill('........'), 'bottom', 'w')).toBeNull();
  });

  test('tidies readings and refuses nonsense', () => {
    expect(toReading(['rnbqkbnr', 'pppppppp', '8', '8', '4P3', '. . . . . . . .', 'PPPP1PPP', 'RNBQKBNR'])?.[4]).toBe('....P...');
    expect(toReading(['rnbqkbnr'])).toBeNull();
    expect(toReading('nope')).toBeNull();
  });
});

describe('letters that sound alike', () => {
  const start = () => new Chess();
  const list = (text: string, fen = START, learned = {}) => hearings(text, new Chess(fen), learned).map(h => h.move.san);

  test('a and e: both are considered when both are legal', () => {
    expect(list('a4').slice(0, 2)).toEqual(['a4', 'e4']);
    expect(list('e4').slice(0, 2)).toEqual(['e4', 'a4']);
  });
  test('only the legal one is left when the other is impossible', () => {
    expect(list('a5', after('e4', 'd5'))).toEqual(['e5']); // e4-e5 can be played, a2-a5 can't
    expect(list('knight a5', after('e4', 'e6', 'Nf3', 'a6'))).toEqual(['Ne5']);
  });
  test('spelling it out settles it', () => {
    expect(list('echo 4')).toEqual(['e4']);
    expect(list('alpha four')).toEqual(['a4']);
    expect(list('a like alpha 4')).toEqual(['a4']);
    expect(list('E as in elephant 4')).toEqual(['e4']);
    expect(list('pawn from e2 to e4')).toEqual(['e4']);
  });
  test('learns from corrections', () => {
    expect(list('a4', START, { ae: 2 })[0]).toBe('e4');
    expect(list('a4', START, { ae: 1, aa: 3 })[0]).toBe('a4');
  });
  test('recognises being corrected', () => {
    expect(parseCorrection('no, I said e4')).toBe('e4');
    expect(parseCorrection('No no e4')).toBe('e4');
    expect(parseCorrection('I meant knight f3')).toBe('knight f3');
    expect(parseCorrection('no, not a4, e4')).toBe('e4');
    expect(parseCorrection("that's wrong")).toBe('');
    expect(parseCorrection('knight f3')).toBeNull();
    expect(parseCorrection('nothing special')).toBeNull();
    expect(start().history()).toEqual([]);
  });
});
