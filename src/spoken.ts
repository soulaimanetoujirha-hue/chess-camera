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
  a: 'a', ay: 'a', hey: 'a', eh: 'a', ah: 'a', b: 'b', be: 'b', bee: 'b', c: 'c', see: 'c', sea: 'c', d: 'd', dee: 'd',
  e: 'e', he: 'e', ee: 'e', i: 'e', y: 'e', f: 'f', ef: 'f', if: 'f', g: 'g', gee: 'g', jee: 'g', h: 'h', age: 'h', each: 'h', aitch: 'h',
};
const RANKS: Record<string, string> = {
  1: '1', one: '1', won: '1', 2: '2', two: '2', to: '2', too: '2', 3: '3', three: '3', tree: '3', free: '3',
  4: '4', four: '4', for: '4', fore: '4', 5: '5', five: '5', 6: '6', six: '6', sex: '6', sicks: '6',
  7: '7', seven: '7', 8: '8', eight: '8', ate: '8',
};
// Words that name a letter beyond doubt, for when plain letters keep being misheard.
const SPELLED: Record<string, string> = {
  alpha: 'a', alfa: 'a', apple: 'a', bravo: 'b', boy: 'b', charlie: 'c', cat: 'c', delta: 'd', dog: 'd', echo: 'e', eko: 'e', elephant: 'e', egg: 'e',
  foxtrot: 'f', fox: 'f', golf: 'g', george: 'g', hotel: 'h', house: 'h',
};
const WHOLE: Record<string, string> = { before: 'b4', default: 'd4', therefore: 'd4', even: 'e7', evan: 'e7', deux: 'd2', '8': '8' };

/** Squares in a list of words, with where each one starts and ends. */
function squares(w: string[]): { at: number; end: number; name: string }[] {
  const out: { at: number; end: number; name: string }[] = [];
  for (let i = 0; i < w.length; i++) {
    const joined = w[i].match(/^([a-h])([1-8])$/);
    if (joined || WHOLE[w[i]]?.length === 2) { out.push({ at: i, end: i + 1, name: joined ? w[i] : WHOLE[w[i]] }); continue; }
    const f = SPELLED[w[i]] ?? FILES[w[i]], r = RANKS[w[i + 1]];
    // "to" is only a 2 when no better reading follows ("e to e4").
    if (f && r && !(w[i + 1] === 'to' && w[i + 2] && (FILES[w[i + 2]] || /^[a-h][1-8]$/.test(w[i + 2])))) {
      out.push({ at: i, end: i + 2, name: f + r });
      i++;
    }
  }
  return out;
}

const NOT_A_MOVE = /\b(what|why|how|who|when|where|should|would|could|can|could|does|did|do|is|are|was|were|if i|think|hint|help|explain|tell|don't|dont|not)\b/;

/** "e as in echo" and "e like elephant" become just the letter's own word. */
const tidy = (text: string) => text.toLowerCase().replace(/\b[a-h] (?:as in|like|for|as) (alpha|alfa|apple|bravo|boy|charlie|cat|delta|dog|echo|elephant|egg|foxtrot|fox|golf|george|hotel|house)\b/g, '$1')
  .replace(/\b(alpha|alfa|apple|bravo|boy|charlie|cat|delta|dog|echo|elephant|egg|foxtrot|fox|golf|george|hotel|house)[\s-]?([1-8])\b/g, (_, l: string, r: string) => ` ${SPELLED[l]}${r} `);

/**
 * The move somebody said out loud, if it can only be one: "knight f3", "e4",
 * "bishop takes on c6", "I castle". Null when unclear, or when it is a question.
 * With `file`, the square it goes to is read as being on that file instead.
 */
export function parseSpokenMove(text: string, chess: Chess, file?: string): Move | null {
  const clean = tidy(text).replace(/([a-h])[\s-]?([1-8])\b/g, ' $1$2 ').replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim();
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
  if (file && found.length) found[found.length - 1].name = file + found[found.length - 1].name[1];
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

/** Letters that sound alike, with how easily one is taken for the other. */
const ALIKE: Record<string, Record<string, number>> = {
  a: { e: 0.6, h: 0.35 }, e: { a: 0.6, b: 0.2, d: 0.2, c: 0.12, g: 0.12 }, h: { a: 0.35 },
  b: { d: 0.35, e: 0.2, g: 0.15, c: 0.1 }, d: { b: 0.35, e: 0.2, g: 0.2, c: 0.15 }, c: { d: 0.15, g: 0.2, b: 0.1, e: 0.12 }, g: { d: 0.2, c: 0.2, b: 0.15, e: 0.12 }, f: {},
};

/** How often a letter that was heard turned out to be another: "ae" = heard a, meant e. */
export type Mishearings = Record<string, number>;

export interface Hearing { move: Move; heard: string; meant: string; weight: number }

/**
 * Every move the words may stand for, most likely first, going by sound and by
 * what this player was misheard on before. One entry when the letter was spelled out.
 */
export function hearings(text: string, chess: Chess, learned: Mishearings = {}): Hearing[] {
  const literal = parseSpokenMove(text, chess);
  const w = tidy(text).replace(/([a-h])[\s-]?([1-8])\b/g, ' $1$2 ').replace(/[^a-z0-9' ]/g, ' ').trim().split(/\s+/);
  const target = squares(w).at(-1);
  if (!target) return literal ? [{ move: literal, heard: '', meant: '', weight: 1 }] : [];
  const heard = target.name[0];
  const total = Object.entries(learned).reduce((s, [k, n]) => (k[0] === heard ? s + n : s), 0);
  const weigh = (meant: string, base: number) => (base + 2 * (learned[heard + meant] ?? 0)) / (1 + 2 * total);
  const out: Hearing[] = [];
  if (literal) out.push({ move: literal, heard, meant: heard, weight: weigh(heard, 1) });
  // "from e2 to e4" or a spelled-out letter leaves nothing to doubt.
  const spelled = new RegExp(`\\b(${Object.keys(SPELLED).join('|')})\\b`).test(text.toLowerCase());
  if (literal && (spelled || squares(w).length > 1)) return out;
  if (spelled) return out;
  const named = w.some(x => PIECES.some(([re]) => re.test(x)));
  for (const [meant, base] of Object.entries(ALIKE[heard])) {
    const move = parseSpokenMove(text, chess, meant);
    // A bare square means a pawn.
    if (move && (named || move.piece === 'p') && !out.some(o => o.move.lan === move.lan)) out.push({ move, heard, meant, weight: weigh(meant, base) });
  }
  return out.sort((a, b) => b.weight - a.weight);
}

/** "No, I said e4": what is left after the objection, or null if it isn't one. */
export function parseCorrection(text: string): string | null {
  const t = text.trim().replace(/^(oh|hey|wait|claude|sorry)[, ]+/i, '');
  const m = t.match(/^(?:no+|nope|nah|wrong|that'?s (?:not (?:it|right|what i said)|wrong)|not that(?: one)?|i (?:said|meant|mean))\b[\s,.!]*(.*)$/i);
  if (!m) return null;
  return m[1].replace(/^(?:(?:no\b|it'?s|it was|i (?:said|meant|mean|played|play|want)|that was wrong|not (?:the )?\S+(?: \S+)?,)[\s,.]*)+/i, '').trim();
}

/** A word that makes a letter clear, for asking "e, like echo?". */
export const LIKE: Record<string, string> = { a: 'alpha', b: 'bravo', c: 'charlie', d: 'delta', e: 'echo', f: 'foxtrot', g: 'golf', h: 'hotel' };

export type Command =
  | { kind: 'undo' } | { kind: 'repeat' } | { kind: 'stop' }
  | { kind: 'new'; side?: 'w' | 'b' }
  | { kind: 'level'; level?: 'easy' | 'medium' | 'hard' | 'genius'; change?: 1 | -1 };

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
  if (/\b(harder|stronger|smarter|too (easy|weak|dumb))\b/.test(t)) return { kind: 'level', change: 1 };
  const level = t.match(/^(?:play |make it |set (?:it )?(?:to )?|level |go )?(easy|medium|hard|genius|max|maximum|smartest|your best)(?: mode| level)?$/)?.[1];
  if (level) return { kind: 'level', level: /easy|medium|hard/.test(level) ? level as 'easy' : 'genius' };
  return null;
}

/** Looks like an attempt at a move, so worth asking which one was meant. */
export function soundsLikeMove(text: string): boolean {
  const w = text.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  if (w.length > 8 || NOT_A_MOVE.test(w.join(' '))) return false;
  return squares(w).length > 0 || w.some(x => /^(takes?|captures?|moves?|played|castle)$/.test(x) || PIECES.some(([re]) => re.test(x)));
}
