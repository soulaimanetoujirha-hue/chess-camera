import { Chess, type Move, type Square } from 'chess.js';

/** A board as read from a photo: 8 strings of 8, as seen, top to bottom. "K" white king, "k" black, "." empty. */
export type Reading = string[];

/** Checks and tidies what came back from Claude. */
export function toReading(value: unknown): Reading | null {
  if (!Array.isArray(value) || value.length !== 8) return null;
  const rows = value.map(r => String(r).replace(/[\s|/]/g, '').replace(/[1-8]/g, n => '.'.repeat(Number(n))).replace(/[_\-*·]/g, '.'));
  return rows.every(r => /^[prnbqkPRNBQK.]{8}$/.test(r)) ? rows : null;
}

export function rotate(rows: Reading): Reading {
  return rows.map((_, r) => rows.map((_, c) => rows[7 - c][r]).join(''));
}

const FILES = 'abcdefgh';
/** The position with White at the bottom, in the same form as a reading. */
export function rowsOf(chess: Chess): Reading {
  return chess.board().map(row => row.map(p => (p ? (p.color === 'w' ? p.type.toUpperCase() : p.type) : '.')).join(''));
}

/** Differences: a piece missed or of the wrong colour counts 1, a piece of the right colour mistaken for another 0.4. */
function distance(a: Reading, b: Reading): number {
  let d = 0;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const x = a[r][c], y = b[r][c];
      if (x === y) continue;
      const colour = (v: string) => (v === '.' ? 0 : v < 'a' ? 1 : 2);
      d += colour(x) === colour(y) ? 0.4 : 1;
    }
  }
  return d;
}

export type Seen =
  | { kind: 'move'; move: Move }      // the board shows this move having been played
  | { kind: 'same' }                  // the board matches the game
  | { kind: 'unclear'; options: Move[] }
  | { kind: 'other' };                // a different position altogether

/**
 * Works out what a photo says about the game. Reading a photo is never perfect,
 * so the reading is compared with every position the game could be in now, from
 * all four sides, and the closest one wins if it is clearly closest.
 */
export function compare(reading: Reading, chess: Chess): Seen {
  let views = reading;
  const turned: Reading[] = [];
  for (let i = 0; i < 4; i++) turned.push(views), (views = rotate(views));
  const nearest = (rows: Reading) => Math.min(...turned.map(t => distance(t, rows)));

  const options = [{ move: null as Move | null, d: nearest(rowsOf(chess)) }];
  for (const move of chess.moves({ verbose: true })) {
    if (move.promotion && move.promotion !== 'q') continue;
    options.push({ move, d: nearest(rowsOf(new Chess(move.after))) });
  }
  options.sort((a, b) => a.d - b.d);
  const [best, second] = options;
  if (best.d > 7) return { kind: 'other' };
  if (second && second.d - best.d < 0.9) return { kind: 'unclear', options: options.filter(o => o.move && o.d - best.d < 0.9).slice(0, 3).map(o => o.move!) };
  return best.move ? { kind: 'move', move: best.move } : { kind: 'same' };
}

/** A game that starts from a position in a photo; null if it can't be a real one. */
export function gameFrom(reading: Reading, whiteSide: string, turn: 'w' | 'b'): Chess | null {
  let rows = reading;
  // Rotating clockwise: right goes to the bottom first, then the top, then the left.
  const turns = { bottom: 0, right: 1, top: 2, left: 3 }[whiteSide] ?? 0;
  for (let i = 0; i < turns; i++) rows = rotate(rows);
  const at = (sq: Square) => rows[8 - Number(sq[1])][FILES.indexOf(sq[0])];
  const castling = [['K', 'e1', 'h1', 'K', 'R'], ['Q', 'e1', 'a1', 'K', 'R'], ['k', 'e8', 'h8', 'k', 'r'], ['q', 'e8', 'a8', 'k', 'r']]
    .filter(([, k, r, king, rook]) => at(k as Square) === king && at(r as Square) === rook).map(([c]) => c).join('') || '-';
  const placement = rows.map(r => r.replace(/\.+/g, dots => String(dots.length))).join('/');
  try {
    const chess = new Chess(`${placement} ${turn} ${castling} - 0 1`);
    // The side that just moved can't have left its king in check.
    const other = new Chess(`${placement} ${turn === 'w' ? 'b' : 'w'} ${castling} - 0 1`);
    return other.isCheck() || chess.isGameOver() ? null : chess;
  } catch {
    return null;
  }
}
