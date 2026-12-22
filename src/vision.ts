import type { Chess, Color, Move, PieceSymbol, Square } from 'chess.js';
import { homography, project, rotateCorners, type Camera, type Corners, type Frame, type Homography } from './geometry';

/** Top-down view of the board: PX samples per square, MARGIN extra squares on each side. */
export const PX = 16;
export const MARGIN = 1;
export const SIZE = PX * (8 + 2 * MARGIN);

/** SIZE x SIZE RGB samples, 0-255. */
export type Patch = Float32Array;

export function warp(frame: Frame, h: Homography): Patch {
  const out = new Float32Array(SIZE * SIZE * 3);
  const { data, width, height } = frame;
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      const o = (j * SIZE + i) * 3;
      // 2x2 supersampling keeps fine wood grain from flickering.
      for (let s = 0; s < 4; s++) {
        const p = project(h, (i + 0.25 + (s & 1) / 2) / PX - MARGIN, (j + 0.25 + (s >> 1) / 2) / PX - MARGIN);
        const x = Math.min(width - 1, Math.max(0, Math.round(p.x)));
        const y = Math.min(height - 1, Math.max(0, Math.round(p.y)));
        const q = (y * width + x) * 4;
        out[o] += data[q] / 4;
        out[o + 1] += data[q + 1] / 4;
        out[o + 2] += data[q + 2] / 4;
      }
    }
  }
  return out;
}

/** Per-channel gain that maps `b` onto `a`, using the median so moved pieces don't skew it. */
function gains(a: Patch, b: Patch): [number, number, number] {
  return [0, 1, 2].map(c => {
    const r: number[] = [];
    for (let i = c; i < a.length; i += 3 * 7) if (b[i] > 12 && b[i] < 245) r.push(a[i] / b[i]);
    if (r.length < 50) return 1;
    r.sort((x, y) => x - y);
    return Math.min(2, Math.max(0.5, r[r.length >> 1]));
  }) as [number, number, number];
}

/** Average RGB difference that starts to count as change, and that counts fully. */
const LOW = 6, HIGH = 20;
/** How strictly each square of a move must show its own change. */
const WEAK = 2.5;

/** Per-pixel change between two views, 0 (same) to 1 (clearly different). */
export function changeMap(before: Patch, after: Patch): Float32Array {
  const g = gains(before, after);
  const raw = new Float32Array(SIZE * SIZE);
  for (let p = 0; p < raw.length; p++) {
    const i = p * 3;
    raw[p] = (Math.abs(before[i] - after[i] * g[0]) + Math.abs(before[i + 1] - after[i + 1] * g[1])
      + Math.abs(before[i + 2] - after[i + 2] * g[2])) / 3;
  }
  // 3x3 blur: sensor noise averages out, pieces don't.
  const out = new Float32Array(SIZE * SIZE);
  for (let y = 1; y < SIZE - 1; y++) {
    for (let x = 1; x < SIZE - 1; x++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += raw[(y + dy) * SIZE + x + dx];
      out[y * SIZE + x] = Math.min(1, Math.max(0, (s / 9 - LOW) / (HIGH - LOW)));
    }
  }
  return out;
}

export function total(map: Float32Array): number {
  let s = 0;
  for (const v of map) s += v;
  return s / (PX * PX); // in squares' worth of change
}

/**
 * Finds the small slide of the picture that best lines `view` up with `reference`
 * again after the phone was bumped. Returns samples to slide by, and how much
 * change is left once lined up.
 */
export function realign(reference: Patch, view: Patch, reach = 4): { dx: number; dy: number; left: number } {
  const moved = new Float32Array(view.length);
  const attempt = (dx: number, dy: number) => {
    moved.set(reference); // samples without a counterpart count as unchanged
    for (let y = Math.max(0, -dy); y < Math.min(SIZE, SIZE - dy); y++) {
      const from = Math.max(0, -dx), to = Math.min(SIZE, SIZE - dx);
      const o = ((y + dy) * SIZE + from + dx) * 3;
      moved.set(view.subarray(o, o + (to - from) * 3), (y * SIZE + from) * 3);
    }
    return { dx, dy, left: total(changeMap(reference, moved)) };
  };
  let best = attempt(0, 0);
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const a = attempt(dx, dy);
      if (a.left < best.left) best = a;
    }
  }
  return best;
}

/** Typical Staunton proportions, in squares. */
const HEIGHT: Record<PieceSymbol, number> = { p: 0.85, r: 1.0, n: 1.1, b: 1.25, q: 1.45, k: 1.65 };

const centre = (sq: Square): [number, number] => [sq.charCodeAt(0) - 97 + 0.5, 8 - Number(sq[1]) + 0.5];

export interface Candidate { move: Move; score: number }

/** Knows which pixels a piece standing on a square covers, seen from the current camera. */
export class PieceMasks {
  private cache = new Map<string, Uint32Array>();
  constructor(private cam: Camera) {}

  distance(sq: Square): number {
    const [x, y] = centre(sq);
    return Math.hypot(x - this.cam.x, y - this.cam.y);
  }

  mask(sq: Square, type: PieceSymbol): Uint32Array {
    const key = sq + type;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const { cam } = this;
    const [cx, cy] = centre(sq);
    const on = new Set<number>();
    const top = HEIGHT[type];
    for (let k = 0; k <= 12; k++) {
      const z = (top * k) / 12;
      // A point at height z hides the board point further along the same line of sight.
      const lean = z / (cam.z - z);
      const x = cx + (cx - cam.x) * lean, y = cy + (cy - cam.y) * lean;
      const r = (0.34 - 0.14 * (k / 12)) * (1 + lean);
      const x0 = Math.floor((x - r + MARGIN) * PX), x1 = Math.ceil((x + r + MARGIN) * PX);
      const y0 = Math.floor((y - r + MARGIN) * PX), y1 = Math.ceil((y + r + MARGIN) * PX);
      for (let j = Math.max(0, y0); j < Math.min(SIZE, y1); j++) {
        for (let i = Math.max(0, x0); i < Math.min(SIZE, x1); i++) {
          const dx = (i + 0.5) / PX - MARGIN - x, dy = (j + 0.5) / PX - MARGIN - y;
          if (dx * dx + dy * dy <= r * r) on.add(j * SIZE + i);
        }
      }
    }
    const out = Uint32Array.from(on);
    this.cache.set(key, out);
    return out;
  }
}

/** Pieces that leave or appear when a move is played. */
function affected(m: Move): [Square, PieceSymbol][] {
  const list: [Square, PieceSymbol][] = [[m.from, m.piece], [m.to, m.promotion ?? m.piece]];
  if (m.isEnPassant()) list.push([(m.to[0] + m.from[1]) as Square, 'p']);
  else if (m.captured) list.push([m.to, m.captured]);
  if (m.isKingsideCastle()) list.push([('h' + m.from[1]) as Square, 'r'], [('f' + m.from[1]) as Square, 'r']);
  if (m.isQueensideCastle()) list.push([('a' + m.from[1]) as Square, 'r'], [('d' + m.from[1]) as Square, 'r']);
  return list;
}

/**
 * Scores every legal move by how well it explains the change map: overlap between
 * the pixels the move should alter and the pixels that did, as a soft
 * intersection-over-union. Promotions are collapsed to one entry (the queen).
 */
export function rankMoves(chess: Chess, change: Float32Array, masks: PieceMasks): Candidate[] {
  // Distance of the closest piece covering each pixel: anything behind it is hidden.
  const nearest = new Float32Array(SIZE * SIZE).fill(Infinity);
  for (const row of chess.board()) {
    for (const piece of row) {
      if (!piece) continue;
      const d = masks.distance(piece.square);
      for (const p of masks.mask(piece.square, piece.type)) if (d < nearest[p]) nearest[p] = d;
    }
  }
  let all = 0;
  for (const v of change) all += v;

  const owner = new Int32Array(SIZE * SIZE);
  let id = 0;
  const out: Candidate[] = [];
  for (const move of chess.moves({ verbose: true })) {
    if (move.promotion && move.promotion !== 'q') continue;
    const pieces = affected(move);
    const squares = [...new Set(pieces.map(([sq]) => sq))];
    // owner[p] - first = index of the only square explaining pixel p, or SHARED.
    const first = id + 1;
    const SHARED = first + squares.length;
    id = SHARED;
    const covered: number[] = [];
    for (const [sq, type] of pieces) {
      const d = masks.distance(sq);
      const mine = first + squares.indexOf(sq);
      for (const p of masks.mask(sq, type)) {
        if (d > nearest[p] + 1e-3) continue;
        if (owner[p] < first) covered.push(p), (owner[p] = mine);
        else if (owner[p] !== mine) owner[p] = SHARED;
      }
    }
    let hit = 0;
    const own = squares.map(() => 0), seen = squares.map(() => 0);
    for (const p of covered) {
      hit += change[p];
      const k = owner[p] - first;
      if (k < squares.length) own[k] += change[p], seen[k]++;
    }
    // Every square involved must have changed by itself: lifting a piece also
    // alters pixels its destination would cover, but that isn't a move yet.
    const weakest = Math.min(...squares.map((_, k) => (seen[k] > PX ? own[k] / seen[k] : 0.1)));
    const iou = hit / (all + covered.length - hit || 1);
    out.push({ move, score: iou * Math.min(1, 0.2 + weakest * WEAK) });
  }
  return out.sort((a, b) => b.score - a.score);
}

function brightness(patch: Patch, sq: Square): number {
  const [cx, cy] = centre(sq);
  let s = 0, n = 0;
  for (let j = Math.round((cy - 0.22 + MARGIN) * PX); j < (cy + 0.22 + MARGIN) * PX; j++) {
    for (let i = Math.round((cx - 0.22 + MARGIN) * PX); i < (cx + 0.22 + MARGIN) * PX; i++) {
      const o = (j * SIZE + i) * 3;
      s += patch[o] + patch[o + 1] + patch[o + 2];
      n += 3;
    }
  }
  return s / n;
}

/** How well a view fits a known position: white pieces bright, black dark, light squares light. */
function positionFit(patch: Patch, chess: Chess): number {
  const groups: Record<Color | 'light' | 'dark', number[]> = { w: [], b: [], light: [], dark: [] };
  for (let r = 1; r <= 8; r++) {
    for (let f = 0; f < 8; f++) {
      const sq = ('abcdefgh'[f] + r) as Square;
      const piece = chess.get(sq);
      groups[piece ? piece.color : (f + r) % 2 ? 'dark' : 'light'].push(brightness(patch, sq));
    }
  }
  const mean = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
  return mean(groups.w) - mean(groups.b) + mean(groups.light) - mean(groups.dark);
}

/** Works out which tapped corner is a8 by trying all four rotations against the position. */
export function orient(frame: Frame, corners: Corners, chess: Chess): Corners {
  let best = corners, bestFit = -Infinity;
  for (let t = 0; t < 4; t++) {
    const c = rotateCorners(corners, t);
    const fit = positionFit(warp(frame, homography(c)), chess);
    if (fit > bestFit) [best, bestFit] = [c, fit];
  }
  return best;
}
