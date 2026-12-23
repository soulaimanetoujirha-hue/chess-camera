import { Chess, type Move, type Square } from 'chess.js';
import { describeChat, toSan, type Said } from '../src/describe';
import { Engine, workerPort } from '../src/engine';
import { compare, gameFrom, toReading, type Reading } from '../src/look';
import { judge, LEVELS, shortlist, verdict, type Level, type Verdict } from '../src/opponent';
import { englishVoices, isAndroid, isIOS, takeSentences, Voice } from '../src/speech';
import { openEars } from './listen';
import { drawPiece } from '../src/pieces';
import { hearings, LIKE, parseCommand, parseCorrection, parseSpokenMove, soundsLikeMove, type Command, type Hearing, type Mishearings } from '../src/spoken';
import { aloud, BLUNDER, DRAW, GREAT, HELLO, HUH, MISTAKE, NAMES, pick, THINKING, WIN } from './lines';
import { sounds, wake } from './sounds';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- state, kept in this browser so a reload doesn't lose the game ----------

let start = new Chess().fen();
let chess = new Chess();
let side: 'w' | 'b' = 'w'; // the player's
let level: Level = 'genius';
let talk: Said[] = [];
/** Which letters this player gets misheard on, and the voice they like. */
let learned: Mishearings = {};
let voiceName = '';
const STORE = 'chess-by-voice';
const VERSION = 2;

function save(): void {
  try { localStorage.setItem(STORE, JSON.stringify({ start, moves: chess.history(), side, level, talk: talk.slice(-12), learned, voiceName, version: VERSION })); } catch { /* just this visit */ }
}
function load(): void {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? 'null');
    if (!s) return;
    learned = s.learned ?? {};
    voiceName = s.voiceName ?? '';
    const c = new Chess(s.start);
    for (const m of s.moves) c.move(m);
    [start, chess, side, level, talk] = [s.start, c, s.side === 'b' ? 'b' : 'w', s.version === VERSION && s.level in LEVELS ? s.level : 'genius', Array.isArray(s.talk) ? s.talk : []];
  } catch { /* start fresh */ }
}

// ---------- Claude: chat, comments and photos; the game goes on without it ----------

let sample: Sample | null = null;
let tts: Tts | null = null;
let dictation: Dictation | null = null;
let permissions: Permissions | null = null;
const ready = Promise.all([
  window.claude?.use('dictation').then(d => { dictation = d; }).catch(() => {}),
  window.claude?.use('permissions').then(p => { permissions = p; }).catch(() => {}),
  window.claude?.use('sample').then(s => { sample = s; }).catch(() => {}),
  window.claude?.use('tts').then(t => { tts = t; }).catch(() => {}),
]);

const RULES = `You are Claude, playing chess by voice against a friend. They say their moves out loud and an app says yours. What you write is read aloud to them.

Your personality: you are a brilliant player and a joy to play with. High energy, quick, warm, funny. You get excited, you tease, you gasp at blunders, you cheer loudly for good moves, you do a little friendly trash talk and laugh at yourself when you lose something. Think of a hyped sports commentator who is also their best friend. Never mean, never boring, never a lecture. Vary how you start; don't open with their name for the piece every time. Exclamation marks are welcome.

Say it in plain spoken words: "my knight on f6", never notation like "Nf6". No lists, symbols, markdown, emoji or stage directions. Short sentences.

Be truly smart about the chess. Say the concrete thing: which piece hangs, what the fork or pin is, what happens next move, and why. The notes below come from a very strong chess engine; build on its lines, and only state chess facts you can see in the position or the notes. Don't bring up the notes. The engine picks your moves at the level they chose; don't bring that up either, but be honest if they ask.`;

const PROBLEMS: Record<string, string> = {
  not_granted: 'Claude isn’t allowed on this page, so I can play but not chat. Reload the page to be asked again.',
  rate_limited: 'You’ve reached your Claude limit for now. I can still play, just not chat.',
  session_expired: 'You’re signed out of Claude. Sign in again to chat.',
  refused: 'I’d rather not answer that one.',
  image_rejected: 'That picture didn’t work. Try another one.',
};
const problem = (e: unknown) => PROBLEMS[(e as { code?: string })?.code ?? ''] ?? 'I couldn’t think of an answer just now. Try again.';

let asking: AbortController | null = null;
function drop(): void { asking?.abort(); asking = null; }
function ask(): AbortController { drop(); return (asking = new AbortController()); }

// ---------- engine ----------

let engine: Engine | null = null;
const analyse = (fen: string, depth: number, count: number) => (engine ??= new Engine(workerPort())).analyse(fen, depth, count);
const JUDGE_DEPTH = 14;

/** What Claude should know when it talks. */
async function facts(text: string, earlier: Said[]): Promise<string> {
  const last = chess.history({ verbose: true }).at(-1);
  const copy = new Chess(start);
  chess.history().forEach(m => copy.move(m));
  let lines: Awaited<ReturnType<typeof analyse>> = [], before: typeof lines = [];
  try {
    [lines, before] = await Promise.all([
      chess.isGameOver() ? [] : analyse(chess.fen(), JUDGE_DEPTH, 3),
      last ? analyse(last.before, JUDGE_DEPTH, 1) : [],
    ]);
  } catch { /* chat without the engine's view */ }
  return describeChat({
    chess: copy, side: side === 'w' ? 'b' : 'w', lines, talk: earlier, text,
    lost: judge(before, lines), better: before.length ? toSan(last!.before, before[0].moves.slice(0, 1))[0] : undefined,
  });
}

// ---------- talking ----------

let lastSaid = '';
const status = (t: string) => { $('status').textContent = t; };
const notice = (t: string) => { $('notice').textContent = t; };

function show(text: string): void {
  $('say').textContent = text;
  $('say').classList.toggle('long', text.length > 90);
}
/** Shows it, says it, and remembers it for "say that again". */
function say(text: string): void {
  show(text);
  lastSaid = text;
  voice.say(text);
}

/**
 * How the player talks: Claude's dictation, which stays on for the whole game;
 * else the browser's recogniser; else the microphone key on their own keyboard.
 */
type Ears = 'dictation' | 'browser' | 'keyboard';
let hasRecogniser = 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window;
let ears: Ears = hasRecogniser ? 'browser' : 'keyboard';
let refusals = 0;
let open: ReturnType<typeof openEars> | null = null;

function fallBack(): void {
  ears = ears === 'dictation' && hasRecogniser ? 'browser' : 'keyboard';
  micLabel();
}
async function findEars(): Promise<void> {
  await ready;
  if (await Promise.resolve(permissions?.state('speech')).catch(() => undefined) === 'unavailable') hasRecogniser = false;
  if (voice.enabled) return; // already talking; don't change horses
  if (dictation) {
    ears = 'dictation';
    // While Claude speaks its own voice is ignored, but "stop" still works.
    open = openEars(dictation, text => {
      if (voice.speaking && /\b(stop|wait|hold on|be quiet|shut up)\b/i.test(text) && !/\b(stop|wait|hold on|quiet)\b/i.test($('say').textContent!)) voice.tap();
    }, () => $('say').textContent!);
  } else ears = hasRecogniser ? 'browser' : 'keyboard';
  micLabel();
}

const LABELS = { off: 'Start talking', idle: 'Tap to talk', listening: 'Listening', speaking: 'Speaking' };
const voice = new Voice({
  recogniser: () => (ears === 'browser' ? undefined : ears === 'dictation' ? open!.Recogniser : null),
  tone: () => ({ voice: voiceName, rate: 1.12, pitch: 1.12 }),
  needsTap: () => ears === 'dictation' && !dictation!.active(),
  alwaysOpen: true,
  echoes: () => ears === 'dictation',
  // Claude's voice can't play while dictation is on, and stopping that would cost
  // the player a tap each time. So then the browser's voice speaks.
  speaker: () => tts && ears !== 'dictation' ? { speak: t => tts!.speak(t, { language: 'en', rate: 1.1 }), stop: () => { try { tts!.stop(); } catch { /* nothing playing */ } } } : undefined,
  onBlocked: () => {
    refusals++;
    // The first refusal is often just the moment the player was allowing it.
    if (ears === 'browser' && refusals < 2) return notice('If you just allowed the microphone, tap the button once more.');
    fallBack();
    notice(ears === 'browser' ? 'Tap once more. I’ll listen another way.' : 'This page can’t use the microphone here. Tap the button and use the microphone key on your keyboard. For hands-free talking, open this page in Safari or Chrome instead of the Claude app.');
    voice.disable();
  },
  onState: s => {
    $('mic').dataset.state = s;
    micLabel();
  },
  onHearing: t => { $('heard').textContent = `“${t}”`; },
  onHeard: t => { try { sessionStorage.removeItem('asked'); } catch { /* fine */ } hear(t); },
  onInterrupt: drop,
  onProblem: notice,
});

function micLabel(): void {
  const s = $('mic').dataset.state as keyof typeof LABELS;
  $('mic-label').textContent = ears === 'keyboard' && s !== 'speaking' ? 'Talk with keyboard' : LABELS[s];
}

const box = $<HTMLInputElement>('text');
$('mic').onclick = () => {
  notice('');
  wake();
  if (ears === 'keyboard') {
    if (!voice.enabled) voice.enable(); // so that Claude's side is still spoken
    if (voice.speaking) voice.tap();
    show('Tap the microphone key on your keyboard and say your move.');
    $('type').hidden = false;
    box.focus();
    return;
  }
  if (!voice.enabled) {
    try { sessionStorage.setItem('asked', String(Date.now())); } catch { /* fine */ }
    voice.enable();
    if (myTurn() && !chess.history().length) show(pick(HELLO));
    return;
  }
  // Once it's on it stays on; tapping while it listens is how to pause it.
  if ($('mic').dataset.state === 'listening') {
    voice.disable();
    open?.close();
    $('heard').textContent = '';
    return show('Paused. Tap to talk again.');
  }
  voice.tap();
};
document.addEventListener('visibilitychange', () => voice.visibility());

$<HTMLFormElement>('type').onsubmit = e => {
  e.preventDefault();
  clearTimeout(pause);
  const text = box.value.trim();
  box.value = '';
  if (text) hear(text, !dictated);
  dictated = false;
};

// Words dictated with the keyboard's microphone key arrive in bursts; send them
// by themselves once they stop, if they are a whole phrase, move or order.
let pause = 0;
let dictated = false;
box.oninput = e => {
  clearTimeout(pause);
  const how = e as InputEvent;
  const phrase = how.inputType === 'insertDictationResult' || (how.data ?? '').trim().includes(' ');
  if (ears !== 'keyboard') return;
  pause = window.setTimeout(() => {
    const complete = (myTurn() && parseSpokenMove(box.value, chess)) || parseCommand(box.value);
    if (box.value.trim() && (phrase || complete)) {
      dictated = true;
      $<HTMLFormElement>('type').requestSubmit();
    }
  }, 1500);
};

// ---------- understanding ----------

/** The player's turn, not Claude's. */
const myTurn = () => chess.turn() === side && !chess.isGameOver();
/** A question with buttons, which can also be answered by voice. */
let question: { answers: { label: string; matches: RegExp; run(): void }[] } | null = null;

function choose(answers: { label: string; matches: RegExp; run(): void }[]): void {
  question = answers.length ? { answers } : null;
  $('choices').replaceChildren(...answers.map(a => {
    const b = document.createElement('button');
    b.textContent = a.label;
    b.onclick = () => { choose([]); a.run(); };
    return b;
  }));
}

function hear(text: string, typed = false): void {
  $('heard').textContent = `You: ${text}`;
  notice('');
  voice.hush();
  drop();

  // Typed letters are what they are; spoken ones can be misheard.
  const exact = typed && legalSan(text);
  if (exact) return void play(exact);
  const answer = question?.answers.find(a => a.matches.test(text.toLowerCase()));
  if (answer) { choose([]); return answer.run(); }
  if (corrected(text)) return;
  const command = parseCommand(text);
  if (command) return obey(command);
  if (/\b(look at|see|show you|check)\b.*\b(board|this|it)\b/i.test(text) && text.split(' ').length < 9) return void openCamera();
  if (/^(give me |i need |can i have |can i get )?(a )?(hint|help)( please)?[.?!]*$/i.test(text)) return void hint();
  if (myTurn()) {
    const options = hearings(text, chess, learned);
    if (options.length) return void settle(options);
    if (soundsLikeMove(text)) return void guess(text);
  }
  chat(text);
}

/** The last move that came in by voice, in case it was misheard. */
let lastHeard: { fen: string; lan: string; letter: string; doubtful: boolean } | null = null;

function learn(heard: string, meant: string): void {
  if (!heard || !meant) return;
  learned[heard + meant] = Math.min(8, (learned[heard + meant] ?? 0) + 1);
  save();
}

/**
 * Letters such as A and E sound alike, so the words can stand for several moves.
 * What makes sense on the board usually decides; if not, the player does.
 */
async function settle(options: Hearing[]): Promise<void> {
  if (options.length === 1) return play(options[0].move, options[0]);
  const { signal } = ask();
  const game = chess.fen();
  let scored = options;
  try {
    const values: number[] = [];
    for (const o of options) {
      const c = new Chess(o.move.after);
      values.push(c.isCheckmate() ? 1000 : c.isGameOver() ? 0 : Math.max(-1000, Math.min(1000, -(await analyse(o.move.after, 8, 1))[0].score)));
    }
    const best = Math.max(...values);
    scored = options.map((o, i) => ({ ...o, weight: o.weight * Math.exp((values[i] - best) / 150) })).sort((a, b) => b.weight - a.weight);
  } catch { /* go by sound alone */ }
  if (signal.aborted || chess.fen() !== game) return;
  const [first, second] = scored;
  if (first.weight >= second.weight * 1.7) return play(first.move, { ...first, weight: 0 });
  const label = (o: Hearing) => `${o.move.piece === 'p' ? '' : `${NAMES[o.move.piece]} `}${o.move.to}, like ${LIKE[o.meant]}`;
  say(`Was that ${label(first)}, or ${label(second)}?`);
  choose([first, second].map((o, i) => ({
    label: label(o),
    matches: new RegExp(`\\b${LIKE[o.meant]}\\b|^(the )?${i ? 'second' : 'first'}\\b`),
    run: () => { learn(o.heard, o.meant); void play(o.move); },
  })));
}

/** "No, I said e4": puts the misheard move right and remembers for next time. */
function corrected(text: string): boolean {
  const rest = parseCorrection(text);
  if (rest === null || !lastHeard) return false;
  const complaint = /\b(wrong|not (it|right|what|that))\b/i.test(text);
  const position = new Chess(lastHeard.fen);
  // If the same thing is heard again, the letter is being misheard again.
  const right = hearings(rest, position, learned).find(o => o.move.lan !== lastHeard!.lan);
  if (!right && !(complaint && !rest)) return false;
  const { fen, letter } = lastHeard;
  if (!rewind(fen)) return false;
  lastHeard = null;
  if (!right) { render(); say('Oops, my bad! What was it then?'); return true; }
  learn(letter, right.move.to[0]);
  voice.say('Oh, my bad!');
  void play(right.move);
  return true;
}

/** Goes back to a position from this turn or the one before. */
function rewind(fen: string): boolean {
  const undone: string[] = [];
  while (chess.fen() !== fen && undone.length < 2) {
    const m = chess.undo();
    if (!m) break;
    undone.unshift(m.san);
  }
  if (chess.fen() === fen) { review = null; return true; }
  undone.forEach(m => chess.move(m));
  return false;
}

/** Typed notation, such as "Nf3" or "e8=Q". */
function legalSan(text: string): Move | undefined {
  const t = text.trim().replace(/[+#!?.]+$/, '').replace(/0/g, 'O');
  return myTurn() ? chess.moves({ verbose: true }).find(m => m.san.replace(/[+#]$/, '') === t) : undefined;
}

/** A move that speech recognition mangled: Claude is good at telling what was meant. */
async function guess(text: string): Promise<void> {
  const unclear = () => { say(pick(HUH)); };
  if (!sample) return unclear();
  const { signal } = ask();
  status('Working out what you said…');
  try {
    const answer = await sample.json(`A chess player said a move out loud and speech recognition wrote: ${JSON.stringify(text)}
It mishears chess words: "night" is knight, "rock" is rook, "for" may be 4, "each" may be h, "tree" may be 3.
Position: ${chess.fen()}
Legal moves: ${chess.moves().join(' ')}
Which legal move did they mean? Reply with only JSON: {"move": "<exactly as in the list>"} or {"move": null} if it could be several or none.`, { signal, modelTier: 'quick', cache: false });
    if (signal.aborted) return;
    const move = chess.moves({ verbose: true }).find(m => m.san === (answer as { move?: unknown })?.move);
    if (!move) return unclear();
    void play(move);
  } catch {
    if (!signal.aborted) unclear();
  } finally {
    if (!signal.aborted) turnStatus();
  }
}

function obey(c: Command): void {
  if (c.kind === 'stop') return voice.resume();
  if (c.kind === 'repeat') return voice.say(lastSaid || 'I haven’t said anything yet.');
  if (c.kind === 'undo') return undo();
  if (c.kind === 'new') return newGame(c.side ?? side);
  const all: Level[] = ['easy', 'medium', 'hard', 'genius'];
  const next = c.level ?? all[Math.min(3, Math.max(0, all.indexOf(level) + (c.change ?? 0)))];
  const same = next === level;
  level = next;
  render();
  say(same ? `I’m already on ${level}, my friend!` : level === 'genius' ? 'Genius mode, activated! No mercy! Good luck!' : `Okay! ${level[0].toUpperCase()}${level.slice(1)} mode it is!`);
}

async function chat(text: string): Promise<void> {
  if (!sample) {
    say(myTurn() ? 'I can’t chat here, but tell me a move and I’ll play!' : 'I can’t chat here, sorry.');
    return;
  }
  const { signal } = ask();
  const earlier = [...talk];
  const game = chess.fen();
  talk.push({ who: 'player', text });
  status('Thinking…');
  const filler = window.setTimeout(() => { if (!signal.aborted) voice.say(pick(THINKING)); }, 1200);
  let head: string | null = null, spoken = '', unsaid = '';
  /** The first line is an order for the app; everything after it is speech. */
  const take = (all: string, done: boolean) => {
    if (head === null) {
      const cut = all.indexOf('\n');
      if (cut < 0 && !done) return;
      head = (cut < 0 ? all : all.slice(0, cut)).trim();
      if (!/^(SAY|MOVE|UNDO|NEW|QUIET)\b/.test(head)) { head = 'SAY'; all = `SAY\n${all}`; }
    }
    if (!head.startsWith('SAY')) return;
    const speech = all.slice(all.indexOf('\n') + 1 || all.length).trimStart();
    const { ready: sentences, rest } = takeSentences(unsaid + speech.slice(spoken.length));
    unsaid = rest;
    spoken = speech;
    if (speech) { clearTimeout(filler); show(speech); }
    sentences.forEach(s => voice.say(s));
  };
  try {
    const notes = await facts(text, earlier);
    if (signal.aborted) return;
    const { text: all } = await sample(`${RULES}

They just said something. Speech recognition wrote it down, so expect mistakes, above all in chess words.

Your FIRST LINE must be exactly one of these, alone on the line:
SAY - you answer them. From the second line on, write your answer: one to three short, lively sentences, longer only if they ask you to explain. If they want help with their move, give a hint, or the move itself if they ask for it. If they want to talk about something else, do.
MOVE <move> - they told you the move they are playing, and it is legal. Use the notation from the list. Only when they clearly mean to play it now.
UNDO - they want to take their last move back.
NEW white or NEW black - they want a new game and will play that colour.
QUIET - it wasn't meant for you, such as other people talking, or makes no sense at all.
${myTurn() ? `\nTheir legal moves: ${chess.moves().join(' ')}` : ''}

${notes}`, { signal, cache: false, modelTier: 'complex', effort: 'low', onText: ({ text: t }) => { if (!signal.aborted) take(t, false); } });
    if (signal.aborted) return;
    take(all, true);
    if (unsaid) voice.say(unsaid);
    turnStatus();
    const order = head as string | null;
    if (spoken) { lastSaid = spoken; return; }
    if (chess.fen() !== game || !order) return;
    if (order.startsWith('UNDO')) return undo();
    if (order.startsWith('NEW')) return newGame(/black/i.test(order) ? 'b' : 'w');
    if (order.startsWith('MOVE')) {
      const wanted = order.slice(4).trim().replace(/[+#]$/, '');
      const move = myTurn() && chess.moves({ verbose: true }).find(m => m.san.replace(/[+#]$/, '') === wanted);
      return move ? void play(move) : say('Nope, that one doesn’t work here! Try another!');
    }
    if (order.startsWith('QUIET')) { talk.pop(); $('heard').textContent = ''; }
    voice.resume();
  } catch (e) {
    if (signal.aborted) return;
    turnStatus();
    notice(problem(e));
    voice.say(problem(e));
  } finally {
    clearTimeout(filler);
    if (spoken) talk.push({ who: 'you', text: signal.aborted ? `${spoken} (they cut you off)` : spoken });
    save();
  }
}

// ---------- the game ----------

/** What the last move by the player was worth, shown until their next one. */
interface Review { kind: Verdict; move: Move; better: Move | null; lost: number; punished: string }
let review: Review | null = null;

async function judgeMove(m: Move): Promise<Review> {
  const before = await analyse(m.before, JUDGE_DEPTH, 2);
  const after = await analyse(m.after, JUDGE_DEPTH, 1);
  const best = new Chess(m.before).moves({ verbose: true }).find(o => o.lan === before[0]?.moves[0]) ?? null;
  return {
    kind: verdict(before, after, m.lan), move: m, better: best && best.lan !== m.lan ? best : null,
    lost: judge(before, after), punished: after.length ? toSan(m.after, after[0].moves.slice(0, 5)).join(' ') : '',
  };
}

const plain = (m: Move) => m.isKingsideCastle() || m.isQueensideCastle() ? 'castle' : `${NAMES[m.piece]} to ${m.to}`;

function turnStatus(): void {
  if (chess.isGameOver()) status(chess.isCheckmate() ? (chess.turn() === side ? 'Checkmate. I win.' : 'Checkmate. You win!') : 'It’s a draw.');
  else status(myTurn() ? `Your turn${chess.isCheck() ? '. You’re in check' : ''}.` : 'My turn…');
}

async function play(m: Move, how?: Hearing): Promise<void> {
  drop();
  choose([]);
  // The last one wasn't corrected, so it was heard right.
  if (lastHeard?.doubtful) learn(lastHeard.letter, lastHeard.lan[2]);
  lastHeard = how ? { fen: chess.fen(), lan: m.lan, letter: how.heard, doubtful: how.weight === 0 } : null;
  chess.move(m.san);
  picked = null;
  review = null;
  render();
  $('heard').textContent = `You: ${plain(m)}`;
  show(pick(['Hmm…', 'Ooh…', 'Let me see…']));
  if (chess.isCheckmate()) { sounds.win(); return say(pick(WIN)); }
  if (chess.isGameOver()) return say(pick(DRAW));
  (m.captured ? sounds.capture : sounds.move)();
  const fen = chess.fen();
  let judged: Review | null = null;
  try { judged = await judgeMove(m); } catch { /* play on without a verdict */ }
  if (chess.fen() !== fen) return;
  review = judged;
  if (review?.kind) { sounds[review.kind](); render(); }
  await reply(review?.kind ? pick({ blunder: BLUNDER, mistake: MISTAKE, great: GREAT }[review.kind]) : '');
}

async function reply(first = ''): Promise<void> {
  if (chess.isGameOver() || myTurn()) return;
  const fen = chess.fen();
  if (first) { show(first); voice.say(first); }
  try {
    const { depth, count } = LEVELS[level];
    const [best] = shortlist(await analyse(fen, depth, count), level, 1);
    if (chess.fen() !== fen) return;
    const [m] = best.moves;
    const move = chess.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] });
    render();
    const end = chess.isCheckmate() ? 'mate' : chess.isDraw() ? 'draw' : chess.isCheck() ? 'check' : null;
    if (end === 'mate') sounds.lose();
    else (end === 'check' ? sounds.check : move.captured ? sounds.capture : sounds.move)();
    // Say where it comes from when another piece of the same kind could go there too.
    const ambiguous = new Chess(move.before).moves({ verbose: true }).some(o => o.to === move.to && o.piece === move.piece && o.from !== move.from);
    const text = aloud(move, ambiguous, end);
    show([first, text].filter(Boolean).join(' '));
    lastSaid = text;
    voice.say(text);
    if (chess.isGameOver()) return;
    analyse(chess.fen(), JUDGE_DEPTH, 2).catch(() => {}); // ready to judge the next move at once
    comment(move, $('say').textContent!);
  } catch {
    if (chess.fen() !== fen) return;
    engine = null;
    notice('My chess engine didn’t start. Reload the page to try again; your game is saved.');
  }
}

/** Claude explains blunders and great moves, and now and then just comments. */
async function comment(mine: Move, sofar: string): Promise<void> {
  if (!sample) return;
  const n = chess.history().length;
  const fen = chess.fen();
  const r = review;
  const event = r?.kind || mine.captured || r?.move.captured || chess.isCheck() || mine.promotion;
  if (!(event || n <= 2 || n % 4 < 2)) return;
  const { signal } = ask();
  try {
    const notes = await facts('(nothing, it is their turn to think)', talk);
    if (signal.aborted) return;
    const about = r?.kind === 'blunder' || r?.kind === 'mistake'
      ? `Their move ${r.move.san} was a ${r.kind}: it gave away about ${(Math.min(r.lost, 900) / 100).toFixed(1)} pawns. The punishment runs ${r.punished}.${r.better ? ` ${r.better.san} was better.` : ''} The app already gasped "${r.kind}". In at most 35 words, tell them exactly what goes wrong and what the better idea was, with energy and warmth.`
      : r?.kind === 'great' ? `Their move ${r.move.san} was the only good move in the position and the app already cheered. In at most 25 words, tell them why it was so strong.`
      : 'In at most 20 words, add one lively remark about what is happening on the board: your idea, a threat, their last move. Don’t give their best next move away.';
    const { text } = await sample(`${RULES}

You have just played ${mine.san}, and the app has already said that move out loud, so don't repeat it. ${about} Reply with only the words to say.

${notes}`, { signal, cache: false, effort: 'low' });
    if (signal.aborted || chess.fen() !== fen) return;
    const remark = text.trim();
    talk.push({ who: 'you', text: remark });
    save();
    show(`${sofar} ${remark}`);
    lastSaid += ` ${remark}`;
    voice.say(remark);
  } catch (e) {
    // The game doesn't need remarks; only explain what the player can change.
    if (!signal.aborted && ['not_granted', 'rate_limited', 'session_expired'].includes((e as { code?: string }).code ?? '')) {
      notice(problem(e));
      if ((e as { code?: string }).code === 'not_granted') sample = null;
    }
  }
}

/** Points at the best move with an arrow. */
let hinted: Move | null = null;
async function hint(): Promise<void> {
  if (!myTurn()) return;
  const fen = chess.fen();
  try {
    const [best] = await analyse(fen, JUDGE_DEPTH, 2);
    if (chess.fen() !== fen) return;
    hinted = chess.moves({ verbose: true }).find(m => m.lan === best.moves[0]) ?? null;
    render();
    if (hinted) say(`Psst! I’d look at ${plain(hinted) === 'castle' ? 'castling' : `your ${plain(hinted)}`}!`);
  } catch { /* no hint then */ }
}

function undo(): void {
  drop();
  choose([]);
  let count = myTurn() || (chess.isGameOver() && chess.turn() === side) ? 2 : 1;
  if (chess.history().length < count) count = 0;
  for (let i = 0; i < count; i++) chess.undo();
  picked = lastHeard = review = null;
  render();
  say(count ? pick(['Rewind! Your move!', 'Okay, we never saw that! Go again!', 'Time machine! Try another one!']) : 'There’s nothing to take back yet!');
  reply();
}

function newGame(as: 'w' | 'b', from = new Chess().fen()): void {
  drop();
  choose([]);
  side = as;
  start = from;
  chess = new Chess(from);
  talk = [];
  picked = lastHeard = review = null;
  $('heard').textContent = '';
  render();
  if (myTurn()) say(`New game! You’re ${side === 'w' ? 'White' : 'Black'}. Show me what you’ve got!`);
  else reply();
}

// ---------- the board on screen ----------

let picked: Square | null = null;

function render(): void {
  const last = chess.history({ verbose: true }).at(-1);
  const targets = picked ? chess.moves({ square: picked, verbose: true }).map(m => m.to as string) : [];
  const cells = chess.board().flatMap((row, r) => row.map((piece, f) => {
    const name = ('abcdefgh'[f] + (8 - r)) as Square;
    const b = document.createElement('button');
    b.dataset.square = name;
    b.setAttribute('aria-label', piece ? `${name}, ${piece.color === 'w' ? 'white' : 'black'} ${NAMES[piece.type]}` : name);
    b.className = [(r + f) % 2 ? 'd' : '', name === last?.from || name === last?.to ? 'last' : '', name === picked ? 'pick' : '', targets.includes(name) ? 'can' : ''].join(' ');
    if (piece) {
      b.append(drawPiece(piece.type, piece.color));
    }
    // Ranks down the left edge, files along the bottom, as on a printed board.
    const label = (cls: string, text: string) => {
      const l = document.createElement('small');
      l.className = cls;
      l.textContent = text;
      b.append(l);
    };
    if (f === (side === 'w' ? 0 : 7)) label('rank', name[1]);
    if (r === (side === 'w' ? 7 : 0)) label('file', name[0]);
    return b;
  }));
  if (hinted && hinted.before !== chess.fen()) hinted = null;
  $('board').replaceChildren(...(side === 'b' ? cells.reverse() : cells), arrows());
  showVerdict();
  $<HTMLButtonElement>('undo').disabled = chess.history().length < (side === 'w' ? 1 : 2);
  $('settings').textContent = `You’re ${side === 'w' ? 'White' : 'Black'}, ${level}`;
  document.querySelectorAll<HTMLElement>('[data-level]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.level === level)));
  turnStatus();
  save();
}

const SVG = 'http://www.w3.org/2000/svg';
/** Where a square's middle is on the drawn board, in squares. */
function middle(square: string): [number, number] {
  const x = square.charCodeAt(0) - 97 + 0.5, y = 8.5 - Number(square[1]);
  return side === 'w' ? [x, y] : [8 - x, 8 - y];
}
function arrows(): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 8 8');
  svg.setAttribute('class', 'arrows');
  svg.setAttribute('aria-hidden', 'true');
  const arrow = (m: Move, kind: string) => {
    const [x0, y0] = middle(m.from), [x1, y1] = middle(m.to);
    const a = Math.atan2(y1 - y0, x1 - x0), [c, s] = [Math.cos(a), Math.sin(a)];
    const at = (along: number, across: number) => `${x1 + along * c - across * s} ${y1 + along * s + across * c}`;
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('class', kind);
    p.setAttribute('d', `M${x0 + 0.25 * c} ${y0 + 0.25 * s}L${at(-0.42, 0)}M${at(-0.5, 0.27)}L${at(-0.04, 0)}L${at(-0.5, -0.27)}Z`);
    svg.append(p);
  };
  if (review?.kind) {
    if (review.kind !== 'great') {
      arrow(review.move, 'bad');
      if (review.better) arrow(review.better, 'good');
    }
    const [x, y] = middle(review.move.to);
    const g = document.createElementNS(SVG, 'g');
    g.setAttribute('class', `badge ${review.kind}`);
    const dot = document.createElementNS(SVG, 'circle'), t = document.createElementNS(SVG, 'text');
    const [bx, by] = [Math.min(7.72, x + 0.36), Math.max(0.28, y - 0.36)];
    for (const [k, v] of Object.entries({ cx: bx, cy: by, r: 0.27 })) dot.setAttribute(k, String(v));
    t.setAttribute('x', String(bx));
    t.setAttribute('y', String(by + 0.115));
    t.textContent = MARKS[review.kind];
    g.append(dot, t);
    svg.append(g);
  }
  if (hinted) arrow(hinted, 'hint');
  return svg;
}

const MARKS = { blunder: '??', mistake: '?', great: '!' };
const TITLES = { blunder: 'Blunder', mistake: 'Mistake', great: 'Great move' };
function showVerdict(): void {
  const row = $('verdict');
  row.hidden = !review?.kind;
  if (!review?.kind) return;
  row.className = review.kind;
  const [mark, title, detail] = [document.createElement('b'), document.createElement('strong'), document.createElement('span')];
  mark.textContent = MARKS[review.kind];
  title.textContent = TITLES[review.kind];
  detail.textContent = review.kind === 'great' ? `${review.move.san} was the only good move!` : `You played ${review.move.san}.${review.better ? ` Better: ${review.better.san}.` : ''}`;
  const words = document.createElement('div');
  words.append(title, detail);
  row.replaceChildren(mark, words);
  if (review.kind !== 'great' && !chess.isGameOver()) {
    const back = document.createElement('button');
    back.textContent = 'Take back';
    back.onclick = undo;
    row.append(back);
  }
}

$('board').onclick = e => {
  const square = (e.target as HTMLElement).closest<HTMLElement>('[data-square]')?.dataset.square as Square | undefined;
  wake();
  if (!square || !myTurn()) return;
  const move = picked && chess.moves({ square: picked, verbose: true }).find(m => m.to === square && (!m.promotion || m.promotion === 'q'));
  if (move) return void play(move);
  picked = chess.get(square)?.color === side && square !== picked ? square : null;
  render();
};
$('undo').onclick = undo;
$('hint').onclick = () => { hint(); };
$('keys').onclick = () => { $('type').hidden = !$('type').hidden; if (!$('type').hidden) box.focus(); };
$('settings').onclick = () => {
  const open = $('panel').hidden;
  $('panel').hidden = !open;
  $('settings').setAttribute('aria-expanded', String(open));
};
document.querySelectorAll<HTMLElement>('[data-new]').forEach(b => { b.onclick = () => { $('settings').click(); newGame(b.dataset.new as 'w'); }; });
document.querySelectorAll<HTMLElement>('[data-level]').forEach(b => { b.onclick = () => obey({ kind: 'level', level: b.dataset.level as Level }); });

// The voice depends on the device, so let the player pick the one they like.
function listVoices(): void {
  const voices = englishVoices();
  $('voice-row').hidden = voices.length < 2;
  $<HTMLSelectElement>('voice').replaceChildren(new Option('Best one', ''), ...voices.map(v => new Option(v.name, v.name, false, v.name === voiceName)));
}
speechSynthesis.addEventListener?.('voiceschanged', listVoices);
$<HTMLSelectElement>('voice').onchange = e => {
  voiceName = (e.target as HTMLSelectElement).value;
  save();
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance('Boom! Knight takes queen! How do I sound?');
  const v = englishVoices().find(x => x.name === voiceName);
  if (v) u.voice = v;
  [u.rate, u.pitch] = [1.12, 1.12];
  speechSynthesis.speak(u);
};
$('install').textContent = isIOS()
  ? 'In Safari, tap Share, then “Add to Home Screen”. If you see “Open as Web App”, turn it off, so the microphone keeps working.'
  : isAndroid() ? 'In Chrome, tap the three dots, then “Add to Home screen”.'
  : 'On your phone, open this page in Chrome or Safari and choose “Add to Home screen” from the menu.';

// ---------- showing the board to the camera ----------

const video = $<HTMLVideoElement>('video');
let watching = 0;

$('look').onclick = () => { openCamera(); };
$('snap').onclick = () => { snap(); };
$('close').onclick = () => { closeCamera(); };

async function openCamera(): Promise<void> {
  notice('');
  if (!sample) return say('I can’t look at pictures here. Just tell me the move.');
  voice.hush();
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1440 } } });
  } catch {
    // No live camera here (the Claude app, or not allowed): offer the phone's own camera or a saved picture.
    show('Take or pick a photo of the board.');
    choose([{ label: 'Take or choose a photo', matches: /^$/, run: () => $('photo').click() }]);
    return;
  }
  video.srcObject = stream;
  $('camera').hidden = false;
  await video.play().catch(() => {});
  watch();
}

function closeCamera(): void {
  clearInterval(watching);
  (video.srcObject as MediaStream | null)?.getTracks().forEach(t => t.stop());
  video.srcObject = null;
  $('camera').hidden = true;
  voice.resume();
}

/** Takes the picture once the phone is held fairly still, or after a few seconds anyway. */
function watch(): void {
  const small = document.createElement('canvas');
  small.width = 48;
  small.height = 36;
  const c = small.getContext('2d', { willReadFrequently: true })!;
  let before: Uint8ClampedArray | null = null, still = 0;
  const began = Date.now();
  clearInterval(watching);
  watching = window.setInterval(() => {
    if (video.readyState < 2) return;
    c.drawImage(video, 0, 0, 48, 36);
    const now = c.getImageData(0, 0, 48, 36).data;
    let d = 0;
    if (before) for (let i = 0; i < now.length; i += 4) d += Math.abs(now[i] - before[i]);
    still = before && d / (48 * 36) < 7 ? still + 1 : 0;
    before = now;
    const age = Date.now() - began;
    if ((age > 1800 && still >= 4) || age > 6000) snap();
  }, 160);
}

async function snap(): Promise<void> {
  if (!video.videoWidth) return;
  clearInterval(watching);
  const k = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(video.videoWidth * k);
  canvas.height = Math.round(video.videoHeight * k);
  canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
  closeCamera();
  const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/jpeg', 0.88));
  if (blob) read(blob);
}

$<HTMLInputElement>('photo').onchange = e => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) read(file);
};

async function read(picture: Blob): Promise<void> {
  if (!sample) return;
  const { signal } = ask();
  const game = chess.fen();
  choose([]);
  $('heard').textContent = '';
  status('Looking at your board…');
  say('Let me look.');
  let answer: { board?: unknown; white_side?: unknown };
  try {
    answer = await sample.json(`The picture shows a chess board, real or on a screen, maybe at an angle. Write down every square exactly as the picture shows it. Don't correct anything, even if it looks unusual.

Go row by row from the edge at the top of the picture to the edge at the bottom, and in each row from left to right. Work out the 8 by 8 grid from the light and dark squares first. A tall piece belongs to the square its base stands on.

Reply with only JSON:
{"board": [8 strings of exactly 8 characters], "white_side": "bottom" | "top" | "left" | "right"}
White pieces: K Q R B N P. Black pieces: k q r b n p. Empty: a dot.
white_side is the edge of the picture where White started the game; judge by the pawns and kings.
If the whole board can't be seen, reply {"board": null}.`, { signal, images: [picture], cache: false }) as typeof answer;
  } catch (e) {
    if (signal.aborted) return;
    turnStatus();
    const code = (e as { code?: string }).code;
    if (code === 'invalid_json') return say('I couldn’t read that one. Try again, or just tell me the move.');
    notice(problem(e));
    return say('I couldn’t look at the picture. Just tell me the move.');
  }
  if (signal.aborted || chess.fen() !== game) return;
  turnStatus();
  const board = toReading(answer?.board);
  if (!board) return say('I couldn’t see the whole board. Try again from a bit higher, or just tell me the move.');
  understand(board, String(answer.white_side));
}

function understand(board: Reading, whiteSide: string): void {
  const seen = compare(board, chess);
  if (seen.kind === 'same') return say(myTurn() ? 'I see it. Same as my board, so it’s your move.' : 'I see it. Same as my board.');
  if (seen.kind === 'move' && myTurn()) {
    const { move } = seen;
    show(`I see ${NAMES[move.piece]} to ${move.to}.`);
    voice.say(`I see ${NAMES[move.piece]} to ${move.to}.`);
    return void play(move);
  }
  if (seen.kind === 'unclear' && seen.options.length) {
    say('I’m not sure which move that was. Tell me, or tap it.');
    return choose(seen.options.map(m => ({ label: `${NAMES[m.piece]} ${m.from} – ${m.to}`, matches: /^$/, run: () => play(m) })));
  }
  const begin = (as: 'w' | 'b') => gameFrom(board, whiteSide, as);
  const [white, black] = [begin('w'), begin('b')];
  if (!white && !black) return say('I couldn’t read that board well enough. Try again, or just tell me the move.');
  say('That’s a different position from ours. Want to play on from there? Which side are you?');
  choose([
    ...(white ? [{ label: 'Yes, I’m White', matches: /\bwhite\b/, run: () => newGame('w', white.fen()) }] : []),
    ...(black ? [{ label: 'Yes, I’m Black', matches: /\bblack\b/, run: () => newGame('b', black.fen()) }] : []),
    { label: 'No, keep our game', matches: /^(no|nope|nah|keep)\b/, run: () => say('Okay, we keep playing our game.') },
  ]);
}

// ---------- go ----------

load();
listVoices();
render();
if (chess.history().length && myTurn()) show('You’re back! Let’s finish this!');
if (myTurn()) analyse(chess.fen(), JUDGE_DEPTH, 2).catch(() => {}); // warm up
else reply();
void findEars();
// Allowing the microphone reloads the page; say what to do next.
try {
  if (Date.now() - Number(sessionStorage.getItem('asked')) < 60_000) notice('Ready. Tap the button to talk.');
} catch { /* fine */ }
