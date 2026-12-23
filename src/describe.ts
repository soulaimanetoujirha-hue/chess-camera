import { Chess, type Move } from 'chess.js';
import type { Line } from './engine';

export interface Turn {
  chess: Chess;
  /** Moves to choose from, all sound at the current level. */
  options: Line[];
  /** The best line from a proper look, whatever the level. */
  standing: Line;
  /** Centipawns the player's last move lost, and what was better. */
  lost: number;
  better?: string;
  /** The conversation so far. */
  talk: Said[];
}

export interface Said { who: 'you' | 'player'; text: string }

const pawns = (cp: number) => (cp / 100).toFixed(1);

/** Turns engine moves like "g1f3" into "Nf3". */
export function toSan(fen: string, uci: string[]): string[] {
  const c = new Chess(fen);
  return uci.map(m => c.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] }).san);
}

const gameSoFar = (chess: Chess) => chess.pgn().split('\n').filter(l => !l.startsWith('[')).join(' ').trim();

function transcript(talk: Said[]): string {
  if (!talk.length) return '';
  return `Your conversation lately (don't repeat yourself):\n${talk.slice(-12).map(t => `${t.who === 'you' ? 'You' : 'Them'}: ${t.text}`).join('\n')}`;
}

/** Where every piece stands, in words: easier to talk about than a FEN. */
function pieces(chess: Chess): string {
  const names = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
  const list = (color: 'w' | 'b') => chess.board().flat().filter(p => p?.color === color).map(p => `${names[p!.type]} ${p!.square}`).join(', ');
  return `White: ${list('w')}\nBlack: ${list('b')}`;
}

export function describeTurn({ chess, options, standing: best, lost, better, talk }: Turn): string {
  const fen = chess.fen();
  const last = chess.history().at(-1);
  const pgn = gameSoFar(chess);
  const standing = best.mate !== undefined
    ? `${best.mate > 0 ? 'You have' : 'They have'} a forced mate.`
    : `You are ${Math.abs(best.score) < 60 ? 'about level' : best.score > 0 ? `ahead by about ${pawns(best.score)} pawns` : `behind by about ${pawns(-best.score)} pawns`}.`;
  return [
    `You play ${chess.turn() === 'w' ? 'White' : 'Black'}.`,
    `Game so far: ${pgn || '(you make the first move)'}`,
    `Position (FEN): ${fen}`,
    pieces(chess),
    chess.isCheck() ? 'You are in check.' : '',
    standing,
    last && lost >= 80 ? `Their last move, ${last}, gave away about ${pawns(Math.min(lost, 900))} pawns.${better ? ` ${better} was better.` : ''}` : '',
    'Shortlist, each with the likely continuation:',
    ...options.map(o => `- ${toSan(fen, o.moves.slice(0, 5)).join(' ')}`),
    transcript(talk),
  ].filter(Boolean).join('\n');
}

export interface Chat {
  chess: Chess;
  /** Which pieces Claude has; undefined when it watches two people play. */
  side?: 'w' | 'b';
  /** A move Claude has chosen that the player still has to make for it. */
  pending?: Move;
  /** The best lines for the side to move, best first; empty when the game is over. */
  lines: Line[];
  lost: number;
  better?: string;
  /** The camera sees a change that it can't match to a move; undefined without a camera. */
  puzzled?: boolean;
  talk: Said[];
  text: string;
}

export function describeChat({ chess, side, pending, lines, lost, better, puzzled, talk, text }: Chat): string {
  const fen = chess.fen();
  const turn = chess.turn();
  const last = chess.history({ verbose: true }).at(-1);
  const color = (c: 'w' | 'b') => (c === 'w' ? 'White' : 'Black');
  const best = lines[0];
  const winner = best?.mate !== undefined ? (best.mate > 0) === (turn === 'w') : best && best.score * (turn === 'w' ? 1 : -1) > 0;
  return [
    side ? `You play ${color(side)}, they play ${color(side === 'w' ? 'b' : 'w')}.` : 'You are not playing: two people are, and you watch and chat along.',
    `Game so far: ${gameSoFar(chess) || '(no moves yet)'}`,
    pieces(chess),
    chess.isCheckmate() ? `Checkmate: ${color(turn === 'w' ? 'b' : 'w')} won.` : chess.isGameOver() ? 'The game is a draw.'
      : `${color(turn)} to move${chess.isCheck() ? ', in check' : ''}.${pending ? ` You have chosen ${pending.san} and are waiting for them to move the piece for you.` : side === turn ? ' You are still thinking about your move.' : ''}`,
    best && (best.mate !== undefined ? `${color(winner ? 'w' : 'b')} has a forced mate.`
      : Math.abs(best.score) < 60 ? 'The position is about level.' : `${color(winner ? 'w' : 'b')} is ahead by about ${pawns(Math.abs(best.score))} pawns.`),
    last && lost >= 80 ? `The last move, ${last.san}, gave away about ${pawns(Math.min(lost, 900))} pawns.${better ? ` ${better} was better.` : ''}` : '',
    lines.length ? `Best moves for ${color(turn)} now, with the likely continuation:\n${lines.map(l => `- ${toSan(fen, l.moves.slice(0, 5)).join(' ')}`).join('\n')}` : '',
    puzzled === undefined ? '' : puzzled ? 'The camera sees a change on the board that it can\'t match to a move.' : 'The camera agrees with this position.',
    transcript(talk),
    `They just said: "${text}"`,
  ].filter(Boolean).join('\n');
}
