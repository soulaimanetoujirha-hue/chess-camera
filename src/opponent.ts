import type { Line } from './engine';

export type Level = 'easy' | 'medium' | 'hard' | 'genius';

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
  /** Always the best move it can find. */
  genius: { depth: 20, count: 1, window: 0, looseness: 1 },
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

/** Chance of winning, 0 to 1. A pawn matters in an even game and hardly at all in a won one. */
const chance = (cp: number) => 1 / (1 + Math.exp(-0.00368 * cp));

export type Verdict = 'blunder' | 'mistake' | 'great' | null;

/**
 * Judges a move by how much winning chance it threw away. `before` needs two
 * lines to notice a great move: the only good one in the position.
 */
export function verdict(before: Line[], after: Line[], played: string): Verdict {
  if (!before.length || !after.length) return null;
  const drop = chance(before[0].score) - chance(-after[0].score);
  if (drop >= 0.15) return 'blunder';
  if (drop >= 0.1) return 'mistake';
  if (before.length > 1 && before[0].moves[0] === played && chance(before[0].score) - chance(before[1].score) >= 0.15) return 'great';
  return null;
}
