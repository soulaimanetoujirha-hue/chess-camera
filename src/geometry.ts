export interface Point { x: number; y: number }

/** Raw RGBA pixels, same shape as the browser's ImageData. */
export interface Frame { data: Uint8ClampedArray; width: number; height: number }

/**
 * Board coordinates: one unit per square, a8's outer corner at (0,0),
 * h1's outer corner at (8,8). Corner order everywhere is a8, h8, h1, a1.
 */
export type Corners = [Point, Point, Point, Point];

/** Row-major 3x3 matrix mapping board coordinates to image pixels. */
export type Homography = number[];

const BOARD: Corners = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }, { x: 0, y: 8 }];

export function homography(corners: Corners): Homography {
  const rows: number[][] = [];
  corners.forEach(({ x: u, y: v }, i) => {
    const { x, y } = BOARD[i];
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    rows.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  });
  // Gauss-Jordan elimination with partial pivoting.
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(rows[r][c]) > Math.abs(rows[p][c])) p = r;
    if (Math.abs(rows[p][c]) < 1e-9) throw new Error('Corners do not form a usable board');
    [rows[c], rows[p]] = [rows[p], rows[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = rows[r][c] / rows[c][c];
      for (let k = c; k < 9; k++) rows[r][k] -= f * rows[c][k];
    }
  }
  return [...rows.map((row, i) => row[8] / row[i]), 1];
}

export function project(h: Homography, x: number, y: number): Point {
  const w = h[6] * x + h[7] * y + h[8];
  return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
}

/** The same mapping with the board moved by (dx, dy) squares. */
export function shift(h: Homography, dx: number, dy: number): Homography {
  return h.map((v, i) => (i % 3 === 2 ? v + h[i - 2] * dx + h[i - 1] * dy : v));
}

/** Sorts four taps clockwise on screen, or returns null if they aren't a convex quad. */
export function orderCorners(points: Point[]): Corners | null {
  if (points.length !== 4) return null;
  const cx = points.reduce((s, p) => s + p.x, 0) / 4;
  const cy = points.reduce((s, p) => s + p.y, 0) / 4;
  const q = [...points].sort((a, b) =>
    Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)) as Corners;
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const [a, b, c] = [q[i], q[(i + 1) % 4], q[(i + 2) % 4]];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (cross <= 0) return null;
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2 > 1000 ? q : null;
}

export function rotateCorners(c: Corners, turns: number): Corners {
  return [0, 1, 2, 3].map(i => c[(i + turns) % 4]) as Corners;
}

/** Where the camera is, in board coordinates; z is height above the board in squares. */
export interface Camera { x: number; y: number; z: number }

/**
 * Recovers the camera position from the homography, assuming the optical axis
 * goes through the middle of the frame. Used to predict which way tall pieces lean.
 */
export function cameraPosition(h: Homography, width: number, height: number): Camera {
  const cx = width / 2, cy = height / 2;
  const col = (i: number) => [h[i] - cx * h[6 + i], h[3 + i] - cy * h[6 + i], h[6 + i]];
  const [a, b, t] = [col(0), col(1), col(2)];
  const long = Math.max(width, height);

  // r1 ⟂ r2 gives the focal length, except when looking (almost) straight down.
  // Phone main cameras sit near 0.75x the long side, so fall back to that.
  const f2 = -(a[0] * b[0] + a[1] * b[1]) / (a[2] * b[2]);
  const g2 = -(a[0] ** 2 + a[1] ** 2 - b[0] ** 2 - b[1] ** 2) / (a[2] ** 2 - b[2] ** 2);
  const plausible = [f2, g2].map(Math.sqrt).filter(f => f > 0.55 * long && f < 1.3 * long);
  const f = plausible.length ? plausible.reduce((s, x) => s + x, 0) / plausible.length : 0.75 * long;

  const k = (v: number[]) => [v[0] / f, v[1] / f, v[2]];
  const dot = (u: number[], v: number[]) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const r1 = k(a), r2 = k(b), tr = k(t);
  const n1 = dot(r1, r1), n2 = dot(r2, r2);
  const scale = Math.sqrt(Math.sqrt(n1 * n2));
  const r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
  return {
    x: -dot(r1, tr) / n1,
    y: -dot(r2, tr) / n2,
    z: Math.max(2.5, Math.abs(dot(r3, tr)) / scale ** 3),
  };
}
