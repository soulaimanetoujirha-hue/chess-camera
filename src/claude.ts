import type Anthropic from '@anthropic-ai/sdk';
import { Chess, type Move } from 'chess.js';
import { describeChat, describeTurn, toSan, type Chat, type Turn } from './describe';

export { describeTurn, toSan, type Said } from './describe';

const MODEL = 'claude-opus-5-6';
const TIMEOUT_MS = 25_000;

export interface Reply { move: Move; say: string }

/** Something the player can act on; the message is shown as is. */
export class ClaudeError extends Error {
  constructor(message: string, readonly keyProblem = false) { super(message); }
}

const PERSONA = `You are Claude, playing a friendly game of chess against a person at a real board. Their phone's camera shows you their moves, and they move your pieces for you. You two are also talking out loud: what you write is read to them by a computer voice.

Talk the way a friend across the board would, in plain words: "my knight on f6", never notation like "Nf6". No lists, symbols or emoji. Only state chess facts you can see in the position or the notes. Do not mention the notes, an engine, a shortlist or scores.`;

const MOVE_SYSTEM = `${PERSONA}

It is your move. You get the game so far and a shortlist of moves that all suit the level the person chose, so pick by style: the one that makes the most interesting game or fits your plan. Do not try to work out which is strongest.

Then say one or two short sentences about what is happening on the board: your idea, a threat, or their last move. They have already been told which piece to move for you, so don't repeat that. If the notes say their last move lost something, you may tell them kindly what was better.`;

const CHAT_SYSTEM = `${PERSONA}

They just said something. Speech recognition wrote it down, so expect mistakes, above all in chess words: "night" is knight, "before" may be b4, "each five" may be e5.

Answer in one to three short sentences; go longer only if they ask you to explain something. If they ask for help with their move you can give a hint, or the move itself if they want it. If they want to talk about something other than chess, do.

Use a tool instead of answering when one fits:
- take_back: they want their last move back.
- record_move: they tell you which move they just made, and the notes say the camera sees a change it can't read.
- stay_quiet: what was heard isn't meant for you, such as other people talking, or makes no sense at all.`;

let client: { key: string; api: Anthropic } | null = null;

/** The key only ever goes to Anthropic. */
async function connect(key: string) {
  const { default: sdk } = await import('@anthropic-ai/sdk');
  if (client?.key !== key) {
    // The player's own key, typed on their own phone, so calling from the browser is fine.
    client = { key, api: new sdk({ apiKey: key, dangerouslyAllowBrowser: true, timeout: TIMEOUT_MS, maxRetries: 1 }) };
  }
  return { sdk, api: client.api };
}

/** Turns API failures into something the player can act on. */
function explain(e: unknown, sdk: typeof Anthropic): unknown {
  if (e instanceof sdk.AuthenticationError || e instanceof sdk.PermissionDeniedError) {
    return new ClaudeError('Claude didn’t accept your API key. Check it under “Claude’s comments”.', true);
  }
  if (e instanceof sdk.RateLimitError) return new ClaudeError('Claude is over its rate limit right now.');
  if (e instanceof sdk.APIConnectionError) return new ClaudeError('Couldn’t reach Claude. Check your connection.');
  // Running out of credit arrives as a plain 400, and only its message says so.
  if (e instanceof sdk.APIError) return new ClaudeError(`Claude couldn’t answer: ${readable(e)}`);
  return e;
}

/** Lets Claude pick from the shortlist and comment. */
export async function askClaude(key: string, turn: Turn, signal: AbortSignal): Promise<Reply> {
  const { sdk, api } = await connect(key);
  const fen = turn.chess.fen();
  const sans = turn.options.map(o => toSan(fen, o.moves.slice(0, 1))[0]);

  let response;
  try {
    response = await api.beta.messages.create({
      model: MODEL,
      max_tokens: 4000,
      // If a safety check wrongly declines, another model answers in the same call.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: MOVE_SYSTEM,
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
    throw signal.aborted ? e : explain(e, sdk);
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

export type Action = { kind: 'take_back' } | { kind: 'stay_quiet' } | { kind: 'record_move'; move: Move };

const NO_INPUT = { type: 'object' as const, properties: {}, additionalProperties: false };

/**
 * Answers something the player said. `onText` gets the reply piece by piece, so
 * it can be spoken while the rest is still being written.
 */
export async function chatWithClaude(key: string, chat: Chat, onText: (delta: string) => void, signal: AbortSignal): Promise<Action | null> {
  const { sdk, api } = await connect(key);
  const eager = { eager_input_streaming: true };
  let message;
  try {
    const stream = api.beta.messages.stream({
      model: MODEL,
      max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: CHAT_SYSTEM,
      output_config: { effort: 'low' },
      tools: [
        { name: 'take_back', description: 'Take back the player\'s last move (and your reply to it).', input_schema: NO_INPUT, ...eager },
        { name: 'stay_quiet', description: 'Say nothing, because this was not meant for you.', input_schema: NO_INPUT, ...eager },
        {
          name: 'record_move', description: 'Enter the move the player says they just made on the board.', ...eager,
          input_schema: {
            type: 'object', additionalProperties: false, required: ['move'],
            properties: { move: { type: 'string', description: 'A legal move in standard notation, e.g. Nf3' } },
          },
        },
      ],
      messages: [{ role: 'user', content: describeChat(chat) }],
    }, { signal });
    stream.on('text', onText);
    message = await stream.finalMessage();
  } catch (e) {
    throw signal.aborted ? e : explain(e, sdk);
  }
  if (message.stop_reason === 'refusal') throw new ClaudeError('Claude would rather not answer that.');
  if (message.stop_reason !== 'tool_use') return null;

  const call = message.content.find(b => b.type === 'tool_use');
  if (call?.name === 'take_back' || call?.name === 'stay_quiet') return { kind: call.name };
  if (call?.name === 'record_move') {
    const { move } = (call.input ?? {}) as { move?: unknown };
    const legal = chat.chess.moves({ verbose: true }).find(m => m.san.replace(/[+#]$/, '') === String(move).replace(/[+#]$/, ''));
    if (legal) return { kind: 'record_move', move: legal };
    throw new ClaudeError('I didn’t get which move you made. Can you say it again?');
  }
  return null;
}
