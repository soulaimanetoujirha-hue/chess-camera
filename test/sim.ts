import { Chess, type Color, type PieceSymbol } from 'chess.js';
import type { Corners, Frame, Point } from '../src/geometry';

/**
 * A small ray tracer that stands in for a phone looking at a real board:
 * perspective, tall pieces hiding each other, cast shadows, uneven light,
 * sensor noise, and pieces that aren't quite centred on their squares.
 */
export interface SimOptions {
  tilt: number;      // degrees away from straight down
  around: number;    // degrees around the board; 0 = from White's side
  distance: number;  // squares
  width: number;
  height: number;
  noise: number;     // sensor noise, standard deviation
  slop: number;      // how far off-centre pieces stand, in squares
  seed: number;
  colors: { white: V; black: V; light: V; dark: V };
}

type V = [number, number, number];
interface Solid { x: number; y: number; color: V; parts: { z0: number; z1: number; r: number }[]; h: number; r: number }

export const WOOD = { white: [214, 180, 130] as V, black: [62, 40, 28] as V, light: [205, 170, 122] as V, dark: [128, 82, 50] as V };
export const PLASTIC = { white: [236, 230, 212] as V, black: [34, 34, 36] as V, light: [232, 228, 208] as V, dark: [70, 112, 74] as V };

export const DEFAULTS: SimOptions = {
  tilt: 30, around: 0, distance: 15, width: 640, height: 480, noise: 4, slop: 0.1, seed: 1, colors: WOOD,
};

export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PROFILE: Record<PieceSymbol, [number, number][]> = {
  // [height of the slice's top, radius], base first
  p: [[0.14, 0.27], [0.5, 0.13], [0.85, 0.17]],
  r: [[0.16, 0.31], [0.7, 0.19], [1.0, 0.24]],
  n: [[0.16, 0.31], [0.5, 0.2], [1.1, 0.24]],
  b: [[0.16, 0.31], [0.75, 0.14], [1.1, 0.19], [1.28, 0.08]],
  q: [[0.18, 0.34], [1.0, 0.16], [1.4, 0.24], [1.5, 0.08]],
  k: [[0.18, 0.34], [1.1, 0.17], [1.5, 0.25], [1.7, 0.07]],
};

export class Sim {
  readonly o: SimOptions;
  private pieces = new Map<string, Solid & { type: PieceSymbol; side: Color }>();
  private eye!: V; private fwd!: V; private right!: V; private down!: V; private f!: number;
  private rand: () => number;
  private clean: { key: string; px: Float32Array } | null = null;
  hand: Point | null = null;

  constructor(options: Partial<SimOptions> = {}) {
    this.o = { ...DEFAULTS, ...options };
    this.rand = random(this.o.seed);
    this.aim(this.o.tilt, this.o.around, 4, 4);
  }

  /** Points the camera at (x, y) on the board; call again to bump the phone. */
  aim(tilt: number, around: number, x: number, y: number): void {
    this.clean = null;
    const t = (tilt * Math.PI) / 180, a = (around * Math.PI) / 180, d = this.o.distance;
    this.eye = [4 + d * Math.sin(t) * Math.sin(a), 4 + d * Math.sin(t) * Math.cos(a), d * Math.cos(t)];
    this.fwd = norm([x - this.eye[0], y - this.eye[1], 0.2 - this.eye[2]]);
    // Board y grows towards White, so this frame is mirrored; `down` fixes the handedness.
    this.right = [Math.cos(a), -Math.sin(a), 0];
    this.down = norm(cross(this.right, this.fwd)).map(v => -v) as V;
    if (dot(this.down, [Math.sin(a), Math.cos(a), 0]) < 0) this.down = this.down.map(v => -v) as V;
    this.f = 0.78 * this.o.width;
  }

  /** Puts the position on the board. Pieces that didn't move keep their exact spot. */
  set(chess: Chess): void {
    const next = new Map<string, Solid & { type: PieceSymbol; side: Color }>();
    for (const row of chess.board()) {
      for (const p of row) {
        if (!p) continue;
        const old = this.pieces.get(p.square);
        if (old && old.type === p.type && old.side === p.color) { next.set(p.square, old); continue; }
        next.set(p.square, this.solid(p.square, p.type, p.color));
      }
    }
    this.pieces = next;
  }

  remove(square: string): void { this.pieces.delete(square); }

  put(square: string, type: PieceSymbol, side: Color): void { this.pieces.set(square, this.solid(square, type, side)); }

  private solid(square: string, type: PieceSymbol, side: Color) {
    const s = this.o.slop;
    const x = square.charCodeAt(0) - 97 + 0.5 + (this.rand() * 2 - 1) * s;
    const y = 8 - Number(square[1]) + 0.5 + (this.rand() * 2 - 1) * s;
    let z = 0;
    const parts = PROFILE[type].map(([z1, r]) => { const part = { z0: z, z1, r }; z = z1; return part; });
    return { x, y, type, side, h: z, r: PROFILE[type][0][1], parts, color: side === 'w' ? this.o.colors.white : this.o.colors.black };
  }

  /** Where a board point lands in the image. */
  project(x: number, y: number, z = 0): Point {
    const v: V = [x - this.eye[0], y - this.eye[1], z - this.eye[2]];
    const w = dot(v, this.fwd);
    return { x: this.o.width / 2 + (this.f * dot(v, this.right)) / w, y: this.o.height / 2 + (this.f * dot(v, this.down)) / w };
  }

  /** a8, h8, h1, a1 with some finger error. */
  corners(error = 0): Corners {
    const j = () => (this.rand() * 2 - 1) * error;
    return ([[0, 0], [8, 0], [8, 8], [0, 8]] as const).map(([x, y]) => {
      const p = this.project(x, y);
      return { x: p.x + j(), y: p.y + j() };
    }) as Corners;
  }

  frame(exposure = 1): Frame {
    const { width, height, noise } = this.o;
    const key = JSON.stringify([[...this.pieces.values()].map(p => [p.x, p.y, p.type, p.side]), this.hand]);
    if (this.clean?.key !== key) this.clean = { key, px: this.render() };
    const { px } = this.clean;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0, k = 0; i < data.length; i += 4, k += 3) {
      const n = (this.rand() + this.rand() + this.rand() - 1.5) * 2 * noise;
      data[i] = px[k] * exposure + n; data[i + 1] = px[k + 1] * exposure + n; data[i + 2] = px[k + 2] * exposure + n;
      data[i + 3] = 255;
    }
    return { data, width, height };
  }

  private render(): Float32Array {
    const { width, height, colors } = this.o;
    const px = new Float32Array(width * height * 3);
    const solids: Solid[] = [...this.pieces.values()];
    if (this.hand) {
      const parts = [{ z0: 1.2, z1: 2, r: 1.1 }];
      for (let k = 0; k < 5; k++) solids.push({ x: this.hand.x, y: this.hand.y + k * 1.1, color: [205, 150, 120], parts, h: 2, r: 1.1 });
    }
    // Screen-space boxes keep it fast enough to play whole games.
    const boxes = solids.map(s => {
      const ps = [0, s.h].flatMap(z => [-1, 1].flatMap(a => [-1, 1].map(b => {
        return this.project(s.x + a * s.r, s.y + b * s.r, z);
      })));
      return { s, x0: Math.min(...ps.map(p => p.x)), x1: Math.max(...ps.map(p => p.x)), y0: Math.min(...ps.map(p => p.y)), y1: Math.max(...ps.map(p => p.y)) };
    });
    const sun = norm([0.45, -0.3, 1]);
    for (let j = 0; j < height; j++) {
      for (let i = 0; i < width; i++) {
        const u = (i + 0.5 - width / 2) / this.f, v = (j + 0.5 - height / 2) / this.f;
        const dir = [0, 1, 2].map(k => this.fwd[k] + u * this.right[k] + v * this.down[k]) as V;
        let t = -this.eye[2] / dir[2], n: V = [0, 0, 1], color: V | null = null;
        for (const b of boxes) {
          if (i < b.x0 - 1 || i > b.x1 + 1 || j < b.y0 - 1 || j > b.y1 + 1) continue;
          const h = hit(b.s, this.eye, dir, t);
          if (h) { t = h.t; n = h.n; color = b.s.color; }
        }
        const x = this.eye[0] + t * dir[0], y = this.eye[1] + t * dir[1], z = this.eye[2] + t * dir[2];
        let shade = 0.45 + 0.55 * Math.max(0, dot(n, sun));
        if (!color) {
          const on = x >= 0 && x < 8 && y >= 0 && y < 8;
          const border = x > -0.6 && x < 8.6 && y > -0.6 && y < 8.6;
          color = on ? ((Math.floor(x) + Math.floor(y)) % 2 ? colors.dark : colors.light) : border ? [92, 58, 36] : [150, 150, 146];
          if (border) shade *= 0.95 + 0.05 * Math.sin(x * 23 + Math.sin(y * 3) * 2); // grain
          for (const s of solids) {
            if (Math.abs(s.x - x) > 2 || Math.abs(s.y - y) > 2) continue;
            if (hit(s, [x, y, z + 1e-3], sun, 9)) { shade *= 0.72; break; }
          }
        }
        shade *= 0.82 + 0.3 * (i / width); // a window on one side
        const k = (j * width + i) * 3;
        px[k] = color[0] * shade; px[k + 1] = color[1] * shade; px[k + 2] = color[2] * shade;
      }
    }
    return px;
  }
}

function hit(s: Solid, o: V, d: V, limit: number): { t: number; n: V } | null {
  let best: { t: number; n: V } | null = null;
  const ox = o[0] - s.x, oy = o[1] - s.y;
  const a = d[0] * d[0] + d[1] * d[1], b = ox * d[0] + oy * d[1];
  if (b * b < a * (ox * ox + oy * oy - s.r * s.r)) return null; // misses the widest part
  for (const p of s.parts) {
    const disc = b * b - a * (ox * ox + oy * oy - p.r * p.r);
    if (disc > 0 && a > 1e-9) {
      const t = (-b - Math.sqrt(disc)) / a, z = o[2] + t * d[2];
      if (t > 1e-4 && t < limit && z >= p.z0 && z <= p.z1) { limit = t; best = { t, n: [(ox + t * d[0]) / p.r, (oy + t * d[1]) / p.r, 0] }; }
    }
    const tc = (p.z1 - o[2]) / d[2];
    if (tc > 1e-4 && tc < limit && (ox + tc * d[0]) ** 2 + (oy + tc * d[1]) ** 2 <= p.r * p.r) { limit = tc; best = { t: tc, n: [0, 0, 1] }; }
  }
  return best;
}

function dot(a: V, b: V): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a: V, b: V): V { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function norm(a: V): V { const l = Math.sqrt(dot(a, a)); return [a[0] / l, a[1] / l, a[2] / l]; }
