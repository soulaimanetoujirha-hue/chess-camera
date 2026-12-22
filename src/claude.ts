import type Anthropic from '@anthropic-ai/sdk';
import { Chess, type Move } from 'chess.js';
import type { Line } from './engine';

const MODEL = 'claude-opus-5-6';
const TIMEOUT_MS = 25_000;

export interface Turn {
  chess: Chess;
  /** Moves to choose from, all sound at the current level. */
  options: Line[];
  /** The best line from a proper look, whatever the level. */
  standing: Line;
  /** Centipawns the player's last move lost, and what was better. */
  lost: number;
  better?: string;
  /** What was already said this game, so it doesn't repeat itself. */
  said: string[];
}

export interface Reply { move: Move; say: string }

/** Something the player can act on; the message is shown as is. */
export class ClaudeError extends Error {
  constructor(message: string, readonly keyProblem = false) { super(message); }
}

const SYSTEM = `You are Claude, playing a friendly game of chess against a person at a real wooden board. Their phone's camera shows you their moves, and they move your pieces for you.

Each turn you get the game so far and a shortlist of moves. A chess engine has already checked that every move on the shortlist suits the level the person chose, so pick by style: the one that makes the most interesting game or fits your plan. Do not try to work out which is strongest.

Then say one or two short sentences, the way a friend across the board would. They will be read on a phone and later spoken aloud, so use plain words, not notation: "I'll put my knight on f6", not "Nf6". Talk about what is happening on the board: your idea, a threat, or their last move. If the notes say their last move lost something, you may tell them kindly what was better. Only state chess facts you can see in the position or the notes. Do not mention the engine, the shortlist, or scores.`;

const pawns = (cp: number) => (cp / 100).toFixed(1);

/** Turns engine moves like "g1f3" into "Nf3". */
export function toSan(fen: string, uci: string[]): string[] {
  const c = new Chess(fen);
  return uci.map(m => c.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] }).san);
}

export function describeTurn({ chess, options, standing: best, lost, better, said }: Turn): string {
  const fen = chess.fen();
  const last = chess.history().at(-1);
  const pgn = chess.pgn().split('\n').filter(l => !l.startsWith('[')).join(' ').trim();
  const standing = best.mate !== undefined
    ? `${best.mate > 0 ? 'You have' : 'They have'} a forced mate.`
    : `You are ${Math.abs(best.score) < 60 ? 'about level' : best.score > 0 ? `ahead by about ${pawns(best.score)} pawns` : `behind by about ${pawns(-best.score)} pawns`}.`;
  return [
    `You play ${chess.turn() === 'w' ? 'White' : 'Black'}.`,
    `Game so far: ${pgn || '(you make the first move)'}`,
    `Position (FEN): ${fen}`,
    chess.isCheck() ? 'You are in check.' : '',
    standing,
    last && lost >= 80 ? `Their last move, ${last}, gave away about ${pawns(Math.min(lost, 900))} pawns.${better ? ` ${better} was better.` : ''}` : '',
    'Shortlist, each with the likely continuation:',
    ...options.map(o => `- ${toSan(fen, o.moves.slice(0, 5)).join(' ')}`),
    said.length ? `You recently said, so say something different:\n${said.slice(-4).map(s => `- ${s}`).join('\n')}` : '',
  ].filter(Boolean).join('\n');
}

let client: { key: string; api: Anthropic } | null = null;

/** Lets Claude pick from the shortlist and comment. The key only ever goes to Anthropic. */
export async function askClaude(key: string, turn: Turn, signal: AbortSignal): Promise<Reply> {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  if (client?.key !== key) {
    // The player's own key, typed on their own phone, so calling from the browser is fine.
    client = { key, api: new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, timeout: TIMEOUT_MS, maxRetries: 1 }) };
  }
  const fen = turn.chess.fen();
  const sans = turn.options.map(o => toSan(fen, o.moves.slice(0, 1))[0]);

  let response;
  try {
    response = await client.api.beta.messages.create({
      model: MODEL,
      max_tokens: 4000,
      // If a safety check wrongly declines, another model answers in the same call.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      messages: [{ role: 'user', content: describeTurn(turn) }],
      output_config: {
        effort: 'low', // the engine did the calculating; the player is waiting
        format: {
          type: 'json_schema',
          schema: {
            type: 'object',
            properties: {
              move: { type: 'string', enum: sans, description: 'Your move, exactly as on the shortlist' },
              say: { type: 'string', description: 'One or two short spoken sentences' },
            },
            required: ['move', 'say'],
            additionalProperties: false,
          },
        },
      },
    }, { signal });
  } catch (e) {
    if (signal.aborted) throw e;
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
      throw new ClaudeError('Claude didn’t accept your API key. Check it under “Claude’s comments”.', true);
    }
    if (e instanceof Anthropic.RateLimitError) throw new ClaudeError('Claude is over its rate limit right now.');
    if (e instanceof Anthropic.APIConnectionError) throw new ClaudeError('Couldn’t reach Claude. Check your connection.');
    // Running out of credit arrives as a plain 400, and only its message says so.
    if (e instanceof Anthropic.APIError) throw new ClaudeError(`Claude couldn’t answer: ${readable(e)}`);
    throw e;
  }

  if (response.stop_reason !== 'end_turn') throw new ClaudeError('Claude didn’t finish its answer.');
  const text = response.content.findLast(b => b.type === 'text')?.text ?? '';
  let answer: { move?: unknown; say?: unknown };
  try { answer = JSON.parse(text); } catch { throw new ClaudeError('Claude’s answer was garbled.'); }
  if (typeof answer.move !== 'string' || !sans.includes(answer.move) || typeof answer.say !== 'string') {
    throw new ClaudeError('Claude’s answer was garbled.');
  }
  return { move: new Chess(fen).move(answer.move), say: answer.say.trim() };
}

function readable(e: { status?: number; error?: unknown; message: string }): string {
  const inner = (e.error as { error?: { message?: unknown } } | undefined)?.error?.message;
  return typeof inner === 'string' ? inner : `error ${e.status ?? ''}`.trim();
}
