import type { Move, PieceSymbol } from 'chess.js';

const last = new Map<string[], string>();
/** One of the lines at random, but never the same twice in a row. */
export function pick(lines: string[]): string {
  const fresh = lines.filter(l => l !== last.get(lines));
  const line = fresh[Math.floor(Math.random() * fresh.length)] ?? lines[0];
  last.set(lines, line);
  return line;
}

export const NAMES: Record<PieceSymbol, string> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

const CAPTURE = ['Boom!', 'Yoink!', 'Mine now!', 'Chomp!', 'Thank you very much!', 'Snack time!'];
const CHECK = ['Check! Run, little king!', 'Knock knock, check!', 'Check! Feeling the heat?', 'And that’s check!'];
const QUIET = ['', '', '', 'Okay okay!', 'My turn!', 'Watch this!', 'Hmm, yes!', 'Let’s go!'];
const CASTLE = ['Safety first!', 'My king is off to bed!', 'Bunker time!'];
export const BLUNDER = ['Oh no, that’s a blunder!', 'Ouch! Blunder alert!', 'Whoa, whoa, blunder!', 'Yikes, that one’s a blunder!', 'Nooo, my friend, a blunder!'];
export const MISTAKE = ['Ooh, careful, that’s a mistake.', 'Hmm, not your best one!', 'Eek, a little slip there.'];
export const GREAT = ['Wow, great move!', 'Okay, that was brilliant!', 'Ooh, nice one! You saw it!', 'Whoa, where did that come from? Great move!'];
export const WIN = ['Checkmate! You got me! That was awesome! Say new game, I want revenge!', 'Checkmate! Unbelievable, you beat me! Again, again! Say new game!'];
export const DRAW = ['It’s a draw! What a battle! Say new game and we settle this.'];
export const THINKING = ['Ooh, good question!', 'Hmm, let me think!', 'Oh, I like that one. One second!', 'Okay okay, let me see!'];
export const HUH = ['Sorry, which move was that? Give me both squares, like g1 to f3!', 'My ears! Say that move one more time?', 'I missed that one! Which move?'];
export const HELLO = ['I’m all ears! Hit me with your first move!', 'Let’s gooo! What’s your first move?', 'Ready when you are! Show me what you’ve got!'];

/** Claude's own move, said with some life in it but always clearly. */
export function aloud(m: Move, ambiguous: boolean, end: 'mate' | 'draw' | 'check' | null): string {
  const name = NAMES[m.piece][0].toUpperCase() + NAMES[m.piece].slice(1);
  const what = m.isKingsideCastle() ? 'I castle kingside!' : m.isQueensideCastle() ? 'I castle queenside!'
    : `${name}${ambiguous ? ` from ${m.from}` : ''} ${m.captured ? `takes ${NAMES[m.captured]} on` : 'to'} ${m.to}${m.promotion ? `, and now it’s a ${NAMES[m.promotion]}` : ''}${m.captured ? '!' : '.'}`;
  const before = m.captured ? pick(CAPTURE) : /^I castle/.test(what) ? pick(CASTLE) : end ? '' : pick(QUIET);
  const after = end === 'mate' ? 'Checkmate! Good game, that was fun! Rematch?' : end === 'draw' ? 'And that’s a draw! What a fight!' : end === 'check' ? pick(CHECK) : '';
  return [before, what, after].filter(Boolean).join(' ');
}
