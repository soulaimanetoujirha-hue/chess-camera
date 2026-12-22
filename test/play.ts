import { Chess } from 'chess.js';
import { orient } from '../src/vision';
import { Tracker, type Status } from '../src/tracker';
import { orderCorners } from '../src/geometry';
import { Sim, type SimOptions } from './sim';

/** Drives a Tracker with simulated video at 5 frames per second. */
export class Table {
  readonly sim: Sim;
  readonly tracker: Tracker;
  readonly real = new Chess(); // what is truly on the board
  now = 0;

  constructor(options: Partial<SimOptions> = {}) {
    this.sim = new Sim({ width: 480, height: 360, ...options });
    this.sim.set(this.real);
    const taps = [...this.sim.corners(2)].sort((a, b) => a.x * 7 + a.y - b.x * 7 - b.y); // any order
    const { width, height } = this.sim.o;
    this.tracker = new Tracker(orient(this.sim.frame(), orderCorners(taps)!, this.real), width, height);
    this.watch(1.5);
  }

  /** Lets time pass; returns every status except the uneventful ones. */
  watch(seconds: number, exposure = 1): Status[] {
    const seen: Status[] = [];
    for (const end = this.now + seconds * 1000; this.now < end; this.now += 200) {
      const s = this.tracker.push(this.sim.frame(exposure), this.now);
      if (s.kind !== 'moving' && s.kind !== 'ready') seen.push(s);
    }
    return seen;
  }

  /** A hand reaches in, the move is made on the board, the hand leaves. */
  move(san: string, seconds = 2.2): Status[] {
    this.sim.hand = { x: 4, y: 4 };
    const seen = this.watch(0.4);
    this.real.move(san);
    this.sim.set(this.real);
    this.sim.hand = null;
    return [...seen, ...this.watch(seconds)];
  }
}

export const sans = (s: Status[]) => s.map(x => (x.kind === 'move' ? x.move.san : x.kind));
