import { Chess, type Move, type PieceSymbol } from 'chess.js';
import { cameraPosition, homography, shift, type Corners, type Frame, type Homography } from './geometry';
import { changeMap, PieceMasks, PX, rankMoves, realign, SIZE, total, warp, type Candidate, type Patch } from './vision';

export type Status =
  | { kind: 'moving' }                       // something is moving over the board
  | { kind: 'ready' }                        // board matches the game, waiting for a move
  | { kind: 'partial' }                      // board changed, but no legal move explains it (yet)
  | { kind: 'unsure'; options: Move[] }      // a few moves fit, someone has to pick
  | { kind: 'promotion'; options: Move[] }   // pawn reached the last rank, piece unknown
  | { kind: 'move'; move: Move }             // just detected
  | { kind: 'different'; move: Move }        // not the move that was asked for; not played
  | { kind: 'takeback'; move: Move };        // pieces were put back where they came from

/** The board must hold still this long before it is read. */
const STILL_MS = 700;
/** ...and give the same answer for this long before a move counts. */
const CONFIRM_MS = 400;
/** ...or stay ambiguous for this long before the player is asked. */
const ASK_MS = 1500;

/** Change above which the phone itself may have been bumped. */
const BUMP_CHANGE = 2.5;
const MIN_CHANGE = 0.12;  // squares' worth of change below which nothing happened
// These two were tuned on simulated games (test/sim.ts); real boards may need a nudge.
const MIN_SCORE = 0.24;
/** Fainter changes (a pale piece on a pale square) still count if no other move comes close. */
const FAINT_SCORE = 0.17;
const FAINT_LEAD = 5;
/** Views kept for undoing and noticing takebacks. */
const MAX_VIEWS = 20;
const MIN_LEAD = 1.25;    // best move must beat the runner-up by this factor

/**
 * Follows a game from camera frames. The start position is known, so pieces are
 * never recognised: each settled view is compared with the view after the last
 * move, and the legal move that best explains the difference is played.
 */
export class Tracker {
  readonly chess = new Chess();
  private h!: Homography;
  private masks!: PieceMasks;
  /** View of the board after each move; the last one matches the current position. */
  private views: Patch[] = [];
  private previous: Patch | null = null;
  private settled: Patch | null = null;
  /** Like `settled`, but kept while things move: tapping the phone shakes the picture. */
  private still: Patch | null = null;
  private lastMotion = 0;
  private verdict = { key: '', since: 0 };
  /**
   * The last settled view that made no sense. If it was only a bumped piece, the
   * next move stands out against this view better than against the last known one.
   */
  private bumped: Patch | null = null;
  private puzzled = false;
  /** Undone moves, last one undone last, and what the board showed after each; kept until the pieces are back. */
  private undone: { view: Patch; lan: string }[] = [];
  /** The move the player was asked to make for the computer, if any. */
  private expected: Move | null = null;
  /** Best explanations of the last change seen, for manual correction. */
  lastOptions: Move[] = [];

  constructor(corners: Corners, width: number, height: number) {
    this.calibrate(corners, width, height);
  }

  /** (Re)locates the board. The board must currently match the game position. */
  calibrate(corners: Corners, width: number, height: number): void {
    this.h = homography(corners);
    this.masks = new PieceMasks(cameraPosition(this.h, width, height));
    this.views = [];
    this.previous = this.settled = this.still = null;
    this.puzzled = false;
    this.undone = [];
    this.bumped = null;
  }

  /** Where the board is in the picture; follows small bumps of the phone. */
  get mapping(): Homography { return this.h; }

  /** True after an undo, until the pieces have been put back. */
  get waiting(): boolean { return this.undone.length > 0; }

  /** True when the board, at rest, doesn't look like the current position. */
  changed = false;

  push(frame: Frame, now: number): Status {
    const view = warp(frame, this.h);
    const moving = !this.previous || isMotion(this.previous, view);
    this.previous = view;
    if (moving) {
      if (this.puzzled && this.settled) this.bumped = this.settled;
      this.puzzled = this.changed = false;
      this.lastMotion = now;
      this.settled = null;
      this.verdict.key = '';
      return { kind: 'moving' };
    }
    // Averaging over the still period removes most of the sensor noise.
    if (!this.settled) this.settled = view.slice();
    else for (let i = 0; i < view.length; i++) this.settled[i] += (view[i] - this.settled[i]) * 0.3;

    if (now - this.lastMotion < STILL_MS) return { kind: 'moving' };
    this.still = this.settled;
    return this.read(this.settled, now);
  }

  private read(view: Patch, now: number): Status {
    if (!this.views.length) {
      if (this.undone.some(u => total(changeMap(u.view, view)) < 0.5)) return { kind: 'ready' };
      this.undone = [];
      this.views.push(view.slice());
      return { kind: 'ready' };
    }
    const reference = this.views[this.views.length - 1];
    const change = changeMap(reference, view);
    const amount = total(change);
    this.changed = amount >= MIN_CHANGE && !this.undone.length;
    if (amount < MIN_CHANGE) {
      // Follow slow daylight changes.
      for (let i = 0; i < view.length; i++) reference[i] += (view[i] - reference[i]) * 0.05;
      this.verdict.key = '';
      this.undone = [];
      return { kind: 'ready' };
    }
    // After an undo the moves are still on the board, or only some are back; don't
    // read them again. Going by the picture, not by motion, because tapping "undo"
    // shakes the phone.
    if (this.undone.some(u => total(changeMap(u.view, view)) < amount * 0.4)) return { kind: 'ready' };

    let ranked = rankMoves(this.chess, change, this.masks);
    if (this.bumped && !isMove(ranked)) {
      const sinceBump = rankMoves(this.chess, changeMap(this.bumped, view), this.masks);
      if (isMove(sinceBump)) ranked = sinceBump;
    }
    const [best, second] = ranked;
    const found = isMove(ranked);
    this.lastOptions = ranked.slice(0, 4).map(c => c.move);
    if (this.isTakeback(view, change, best?.score ?? 0)) {
      if (!this.stableFor('takeback', now, CONFIRM_MS)) return { kind: 'moving' };
      const move = this.chess.undo()!;
      this.expected = null;
      this.views.splice(-2, 2, view.slice());
      this.bumped = null;
      this.verdict.key = '';
      return { kind: 'takeback', move };
    }
    // With only the reply put back, the board looks like the undone move being played.
    if (found && best.move.lan === this.undone.at(-1)?.lan) return { kind: 'ready' };
    if (this.expected) {
      const { from, to } = this.expected;
      const score = ranked.find(c => c.move.from === from && c.move.to === to)?.score ?? 0;
      // Knowing what to look for, weaker evidence will do.
      if (score >= MIN_SCORE * 0.7 && score >= best.score * 0.8) {
        if (!this.stableFor('expected', now, CONFIRM_MS)) return { kind: 'moving' };
        return { kind: 'move', move: this.play(this.expected) };
      }
      if (found && !(second && best.score < second.score * MIN_LEAD)) {
        if (!this.stableFor('different', now, CONFIRM_MS)) return { kind: 'moving' };
        return { kind: 'different', move: best.move };
      }
    }
    if (!found || this.expected) {
      if (this.undone.length && amount < 0.6 * total(changeMap(this.undone[0].view, view))) {
        // The pieces are back after an undo, though never on the exact same spot.
        this.views[this.views.length - 1] = view.slice();
        this.undone = [];
        return { kind: 'ready' };
      }
      this.verdict.key = '';
      if (!this.puzzled && amount > BUMP_CHANGE && this.recover(reference, view, amount)) return { kind: 'moving' };
      this.puzzled = true;
      return { kind: 'partial' };
    }
    if (second && best.score < second.score * MIN_LEAD) {
      if (!this.stableFor('unsure', now, ASK_MS)) return { kind: 'moving' };
      return { kind: 'unsure', options: this.lastOptions.slice(0, 3) };
    }
    if (!this.stableFor(best.move.lan, now, CONFIRM_MS)) return { kind: 'moving' };
    if (best.move.promotion) {
      const { from, to } = best.move;
      return { kind: 'promotion', options: this.promotions(from, to) };
    }
    return { kind: 'move', move: this.play(best.move) };
  }

  /** Lines the board up again if the phone was nudged. Tried once per still period. */
  private recover(reference: Patch, view: Patch, amount: number): boolean {
    const { dx, dy, left } = realign(reference, view);
    if ((!dx && !dy) || left > amount * 0.6) return false;
    this.h = shift(this.h, dx / PX, dy / PX);
    this.previous = this.settled = this.still = null;
    return true;
  }

  /** Does undoing the last move explain the change better than any new move? */
  private isTakeback(view: Patch, change: Float32Array, forward: number): boolean {
    const older = this.views[this.views.length - 2];
    const last = this.chess.history({ verbose: true }).at(-1);
    if (!older || !last || total(changeMap(older, view)) > 0.6 * total(change)) return false;
    const [best] = rankMoves(new Chess(last.before), change, this.masks);
    return best.move.from === last.from && best.move.to === last.to
      && best.score >= MIN_SCORE && best.score > forward * MIN_LEAD;
  }

  private promotions(from: string, to: string): Move[] {
    return this.chess.moves({ verbose: true }).filter(m => m.from === from && m.to === to);
  }

  private stableFor(key: string, now: number, ms: number): boolean {
    if (this.verdict.key !== key) this.verdict = { key, since: now };
    return now - this.verdict.since >= ms;
  }

  /** Only accept this move next; anything else is reported, not played. */
  expect(move: Move | null): void {
    this.expected = move;
    this.verdict.key = '';
  }

  /** Plays a move the board already shows, detected or picked by the player. */
  play(move: { from: string; to: string; promotion?: PieceSymbol }): Move {
    const { from, to, promotion } = move;
    const played = this.chess.move({ from, to, promotion });
    this.expected = null;
    this.changed = false;
    if (this.still) this.views.push(this.still.slice());
    if (this.views.length > MAX_VIEWS) this.views.shift();
    this.undone = [];
    this.bumped = null;
    this.puzzled = false;
    this.verdict.key = '';
    return played;
  }

  /** Replaces the last detected move; the pieces on the board stay where they are. */
  correct(move: { from: string; to: string; promotion?: PieceSymbol }): Move {
    this.chess.undo();
    this.expected = null;
    return this.chess.move(move);
  }

  /** Takes back the last move; the player is expected to move the pieces back. */
  undo(): Move | null {
    const move = this.chess.undo();
    if (!move) return null;
    // After a recalibration there is no older view: the board is relearned once it changes.
    const view = this.views.pop();
    if (view) this.undone.push({ view, lan: move.lan });
    this.expected = null;
    this.verdict.key = '';
    this.bumped = null;
    this.puzzled = false;
    return move;
  }
}

/** Is the best explanation good enough to be a finished move? */
function isMove([best, second]: Candidate[]): boolean {
  if (!best) return false;
  return best.score >= MIN_SCORE
    || (best.score >= FAINT_SCORE && best.score >= FAINT_LEAD * ((second?.score ?? 0) + 0.02));
}

function isMotion(a: Patch, b: Patch): boolean {
  let n = 0;
  for (let i = 0; i < a.length; i += 3) {
    if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 75) n++;
  }
  return n > SIZE * SIZE * 0.003;
}
