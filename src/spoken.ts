import type { Chess, Move, PieceSymbol } from 'chess.js';

const PIECES: [RegExp, PieceSymbol][] = [
  [/^(knights?|nights?|nite|horses?|nice|k night)$/, 'n'],
  [/^(bishops?|bishop's|vishop|fishop)$/, 'b'],
  [/^(rooks?|rocks?|rook's|rux|brooks?|castle|tower)$/, 'r'],
  [/^(queens?|queen's|quin|clean)$/, 'q'],
  [/^(kings?|king's)$/, 'k'],
  [/^(pawns?|pawn's|pond|porn|prawn|pun|spawn|bon)$/, 'p'],
];
// What speech recognition tends to write for the names of files and ranks.
const FILES: Record<string, string> = {
  a: 'a', ay: 'a', hey: 'a', eh: 'a', b: 'b', be: 'b', bee: 'b', c: 'c', see: 'c', sea: 'c', d: 'd', dee: 'd',
  e: 'e', he: 'e', ee: 'e', f: 'f', ef: 'f', if: 'f', g: 'g', gee: 'g', jee: 'g', h: 'h', age: 'h', each: 'h', aitch: 'h',
};
const RANKS: Record<string, string> = {
  1: '1', one: '1', won: '1', 2: '2', two: '2', to: '2', too: '2', 3: '3', three: '3', tree: '3', free: '3',
  4: '4', four: '4', for: '4', fore: '4', 5: '5', five: '5', 6: '6', six: '6', sex: '6', sicks: '6',
  7: '7', seven: '7', 8: '8', eight: '8', ate: '8',
};
const WHOLE: Record<string, string> = { before: 'b4', default: 'd4', therefore: 'd4', even: 'e7', evan: 'e7', deux: 'd2', '8': '8' };

/** Squares in a list of words, with where each one starts and ends. */
function squares(w: string[]): { at: number; end: number; name: string }[] {
  const out: { at: number; end: number; name: string }[] = [];
  for (let i = 0; i < w.length; i++) {
    const joined = w[i].match(/^([a-h])([1-8])$/);
    if (joined || WHOLE[w[i]]?.length === 2) { out.push({ at: i, end: i + 1, name: joined ? w[i] : WHOLE[w[i]] }); continue; }
    const f = FILES[w[i]], r = RANKS[w[i + 1]];
    // "to" is only a 2 when no better reading follows ("e to e4").
    if (f && r && !(w[i + 1] === 'to' && w[i + 2] && (FILES[w[i + 2]] || /^[a-h][1-8]$/.test(w[i + 2])))) {
      out.push({ at: i, end: i + 2, name: f + r });
      i++;
    }
  }
  return out;
}

const NOT_A_MOVE = /\b(what|why|how|who|when|where|should|would|could|can|could|does|did|do|is|are|was|were|if i|think|hint|help|explain|tell|don't|dont|not)\b/;

/**
 * The move somebody said out loud, if it can only be one: "knight f3", "e4",
 * "bishop takes on c6", "I castle". Null when unclear, or when it is a question.
 */
export function parseSpokenMove(text: string, chess: Chess): Move | null {
  const clean = text.toLowerCase().replace(/([a-h])[\s-]?([1-8])\b/g, ' $1$2 ').replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean || NOT_A_MOVE.test(clean) || clean.split(' ').length > 14) return null;
  const legal = chess.moves({ verbose: true });
  const only = (moves: Move[]): Move | null => {
    // Promotions are one move until a piece is named; a queen is what people mean.
    const kinds = new Set(moves.map(m => m.from + m.to));
    if (kinds.size !== 1) return null;
    return moves.find(m => m.promotion === promotion) ?? moves.find(m => m.promotion === 'q') ?? moves[0];
  };

  const w = clean.split(' ');
  const pieceAt = w.map(x => PIECES.find(([re]) => re.test(x))?.[1]);
  let promotion: PieceSymbol | undefined;
  const p = w.findIndex(x => /^(promot\w*|becomes?|make)$/.test(x));
  if (p >= 0) promotion = pieceAt.slice(p).find(Boolean);

  if (/\b(castles?|castling|rochade)\b/.test(clean) && !squares(w).length) {
    const long = /\b(long|queen|queen's|queenside)\b/.test(clean), short = /\b(short|king|king's|kingside)\b/.test(clean);
    return only(legal.filter(m => (m.isKingsideCastle() && !long) || (m.isQueensideCastle() && !short)));
  }

  const found = squares(w);
  const takes = w.findIndex(x => /^(takes?|taking|took|captures?|captured|x|eats?|ate|grabs?|kills?)$/.test(x));
  const mover = pieceAt.find((q, i) => q && (takes < 0 || i < takes) && (p < 0 || i < p));
  const victim = takes >= 0 ? pieceAt.find((q, i) => q && i > takes && (p < 0 || i < p)) : undefined;

  let moves = legal;
  if (mover) moves = moves.filter(m => m.piece === mover);
  if (victim) moves = moves.filter(m => m.captured === victim);
  if (found.length >= 2) {
    const [from, to] = [found[0].name, found[found.length - 1].name];
    const exact = moves.filter(m => m.from === from && m.to === to);
    if (exact.length) return only(exact);
  }
  if (found.length) {
    const target = found[found.length - 1];
    moves = moves.filter(m => m.to === target.name);
    // "knight b d7", "e takes d5": a lone file or rank says which one.
    const before = w.slice(0, target.at).filter(x => /^[a-h1-8]$/.test(x)).at(-1);
    if (before) moves = moves.filter(m => m.from.includes(before));
    // Without a piece it is a pawn move, if there is one.
    if (!mover && moves.some(m => m.piece === 'p')) moves = moves.filter(m => m.piece === 'p');
  } else if (!(takes >= 0 && (mover || victim))) return null; // "queen" alone is not a move
  return only(moves);
}

export type Command =
  | { kind: 'undo' } | { kind: 'repeat' } | { kind: 'stop' }
  | { kind: 'new'; side?: 'w' | 'b' }
  | { kind: 'level'; level?: 'easy' | 'medium' | 'hard'; change?: 1 | -1 };

/** Short orders that need no thinking. */
export function parseCommand(text: string): Command | null {
  const t = text.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\b(please|okay|ok|hey|claude|so|um|uh)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.split(' ').length > 9) return null;
  if (/^(stop|wait|quiet|be quiet|stop talking|shut up|shush)$/.test(t)) return { kind: 'stop' };
  if (/^(undo|take (it|that|this)?( one| move)?( )?back|take back( that| my)?( move)?|go back( one)?( move)?|oops|(i want to )?undo( that| it| my move)?)$/.test(t)) return { kind: 'undo' };
  if (/^((can you )?(repeat|say)( that| it)?( again)?|again|what( did you say)?|what was (that|your move)|which move|your move again|sorry|pardon)$/.test(t) && t !== 'say') return { kind: 'repeat' };
  const side = /\b(black)\b/.test(t) ? 'b' : /\b(white)\b/.test(t) ? 'w' : undefined;
  if (/\b(new game|start over|restart|another game|play again|start again|rematch)\b/.test(t)) return { kind: 'new', side };
  if (side && /^(i (want|play|am|will|would like)|i'?m|let me|can i)\b.*\b(black|white)( pieces)?$/.test(t)) return { kind: 'new', side };
  if (/\b(easier|too (hard|strong|difficult))\b/.test(t)) return { kind: 'level', change: -1 };
  if (/\b(harder|stronger|too (easy|weak))\b/.test(t)) return { kind: 'level', change: 1 };
  const level = t.match(/^(?:play |make it |set (?:it )?(?:to )?|level |go )?(easy|medium|hard)(?: mode| level)?$/)?.[1];
  if (level) return { kind: 'level', level: level as 'easy' };
  return null;
}

/** Looks like an attempt at a move, so worth asking which one was meant. */
export function soundsLikeMove(text: string): boolean {
  const w = text.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  if (w.length > 8 || NOT_A_MOVE.test(w.join(' '))) return false;
  return squares(w).length > 0 || w.some(x => /^(takes?|captures?|moves?|played|castle)$/.test(x) || PIECES.some(([re]) => re.test(x)));
}
