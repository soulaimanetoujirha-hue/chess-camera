import type { Line } from './engine';

export type Level = 'easy' | 'medium' | 'hard';

interface Strength {
  depth: number;
  /** How many of the engine's moves to look at. */
  count: number;
  /** Never play a move this much worse than the best one, in centipawns. */
  window: number;
  /** How readily worse moves are taken; small means nearly always the best. */
  looseness: number;
}

export const LEVELS: Record<Level, Strength> = {
  easy: { depth: 2, count: 16, window: 600, looseness: 180 },
  medium: { depth: 5, count: 12, window: 300, looseness: 90 },
  hard: { depth: 14, count: 4, window: 30, looseness: 10 },
};

/**
 * Up to `n` moves worth playing at this level, picked at random but leaning
 * towards the better ones. The first is what gets played without Claude.
 */
export function shortlist(lines: Line[], level: Level, n = 3, random: () => number = Math.random): Line[] {
  if (!lines.length) return [];
  const { window, looseness } = LEVELS[level];
  const best = lines[0].score;
  const pool = lines.filter(l => best - l.score <= window);
  const out: Line[] = [];
  while (pool.length && out.length < n) {
    const weights = pool.map(l => Math.exp((l.score - best) / looseness));
    let r = random() * weights.reduce((s, w) => s + w, 0);
    let i = 0;
    while (i < pool.length - 1 && (r -= weights[i]) > 0) i++;
    out.push(...pool.splice(i, 1));
  }
  return out;
}

/** What the player's last move gave away, from the engine's view before and after it. */
export function judge(before: Line[], after: Line[]): number {
  if (!before.length || !after.length) return 0;
  return Math.max(0, before[0].score + after[0].score); // `after` is from the other side
}
