import { Chess, type Move, type PieceSymbol } from 'chess.js';
import { homography, orderCorners, project, rotateCorners, type Corners, type Point } from './geometry';
import { orient } from './vision';
import { Tracker, type Status } from './tracker';
import { askClaude, chatWithClaude, ClaudeError, toSan, type Said } from './claude';
import { Engine, workerPort } from './engine';
import { isIOS, takeSentences, Voice } from './speech';
import { judge, LEVELS, shortlist, type Level } from './opponent';

type Step = 'intro' | 'corners' | 'check' | 'play';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const video = $<HTMLVideoElement>('video');
const overlay = $<HTMLCanvasElement>('overlay');
const loupe = $<HTMLCanvasElement>('loupe');
const statusLine = $('status');
const moveLine = $('move');
const choices = $('choices');

const NAMES: Record<PieceSymbol, string> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const GLYPHS: Record<PieceSymbol, string> = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };

/** Frames are analysed at this size (long side) - plenty for the board, light on the phone. */
const FRAME_SIZE = 640;
const FRAME_MS = 150;
const work = document.createElement('canvas');
const pixels = work.getContext('2d', { willReadFrequently: true })!;

let step: Step = 'intro';
let taps: Point[] = [];
let corners: Corners | null = null;
let tracker: Tracker | null = null;
let fresh = false; // setting up another game with the camera already in place
let holdUntil = 0; // keep a one-off message readable for a moment
let shown = ''; // what the choice buttons currently ask

// ---------- settings ----------

const settings = {
  side: 'w' as 'w' | 'b' | 'none', // which pieces the person plays; none = two people
  level: 'easy' as Level,
  key: '',
  voice: false,
  barge: null as boolean | null, // interrupt by voice; null = whatever suits the device
};
const STORE = 'chess-camera';
try { Object.assign(settings, JSON.parse(localStorage.getItem(STORE) ?? '{}')); } catch { /* start fresh */ }

function save(): void {
  try { localStorage.setItem(STORE, JSON.stringify(settings)); } catch { /* private mode: just this visit */ }
  $('talk-state').textContent = settings.key ? 'on' : 'off';
  $<HTMLFieldSetElement>('levels').disabled = settings.side === 'none';
}

const setup = $<HTMLFormElement>('setup');
(setup.elements.namedItem('side') as RadioNodeList).value = settings.side;
(setup.elements.namedItem('level') as RadioNodeList).value = settings.level;
setup.onchange = () => {
  const data = new FormData(setup);
  settings.side = data.get('side') as typeof settings.side;
  settings.level = (data.get('level') as Level | null) ?? settings.level; // absent while disabled
  save();
};
setup.onsubmit = e => e.preventDefault();
const keyInput = $<HTMLInputElement>('key');
keyInput.value = settings.key;
keyInput.onchange = () => { settings.key = keyInput.value.trim(); rejectedKey = ''; notice(''); save(); };
$('forget').onclick = () => { keyInput.value = ''; settings.key = ''; notice(''); save(); };

function notice(text: string): void { $('notice').textContent = text; }

function go(next: Step, message: string): void {
  step = next;
  document.body.dataset.step = next;
  document.body.toggleAttribute('data-playing', tracker !== null);
  document.body.toggleAttribute('data-setup', next === 'intro' || (next === 'check' && fresh));
  statusLine.textContent = message;
  offer([]);
  $('fixer').hidden = true;
  $('fix').setAttribute('aria-expanded', 'false');
  draw();
}

const tapMessage = () => ['Tap the 4 corners of the squares (not the wooden edge), in any order.', '3 corners to go.', '2 corners to go.', 'Last corner.'][taps.length];

// ---------- camera ----------

async function openCamera(): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia) {
    statusLine.textContent = 'The browser only allows the camera on a secure page. Open the address that starts with https://.';
    return;
  }
  try {
    video.srcObject = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 960 } },
    });
    await video.play();
  } catch (e) {
    const name = (e as DOMException).name;
    statusLine.textContent = name === 'NotAllowedError' ? 'Camera access is blocked. Allow it for this page in your browser settings, then try again.'
      : name === 'NotFoundError' ? 'No camera found on this device.'
      : `The camera did not start (${name}). Close other apps that use it and try again.`;
    return;
  }
  keepAwake();
  if (step === 'intro') {
    taps = [];
    go('corners', tapMessage());
  }
}

async function keepAwake(): Promise<void> {
  try { await navigator.wakeLock?.request('screen'); } catch { /* low battery: the screen may dim */ }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden || step === 'intro') return;
  const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  if (!track || track.readyState === 'ended') openCamera();
  else { video.play().catch(() => {}); keepAwake(); }
});

/** Copies the current picture for analysis; false if there is none. Notices rotation. */
function grab(): ImageData | null {
  const { videoWidth: w, videoHeight: h } = video;
  if (!w || video.readyState < 2) return null;
  const k = FRAME_SIZE / Math.max(w, h);
  const width = Math.round(w * k), height = Math.round(h * k);
  if (work.width !== width || work.height !== height) {
    work.width = width;
    work.height = height;
    if (corners || taps.length) {
      corners = null;
      taps = [];
      go('corners', `The picture turned. ${tapMessage()}`);
    }
  }
  pixels.drawImage(video, 0, 0, width, height);
  return pixels.getImageData(0, 0, width, height);
}

// ---------- corners ----------

let dragging: { set: (p: Point) => void } | null = null;

function toFrame(e: PointerEvent): Point {
  const r = overlay.getBoundingClientRect();
  const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));
  return {
    x: clamp(((e.clientX - r.left) / r.width) * work.width, work.width),
    y: clamp(((e.clientY - r.top) / r.height) * work.height, work.height),
  };
}

overlay.addEventListener('pointerdown', e => {
  if (step !== 'corners' && step !== 'check') return;
  if (!work.width || (step === 'corners' && taps.length >= 4)) return;
  const p = toFrame(e);
  const points = step === 'check' ? corners! : taps;
  const reach = (44 / overlay.clientWidth) * work.width;
  let i = points.findIndex(q => Math.hypot(q.x - p.x, q.y - p.y) < reach);
  if (i < 0) {
    if (step === 'check') return;
    i = taps.push(p) - 1;
  }
  dragging = { set: q => { points[i] = q; } };
  overlay.setPointerCapture(e.pointerId);
  magnify(e);
  draw();
});

overlay.addEventListener('pointermove', e => {
  if (!dragging) return;
  dragging.set(toFrame(e));
  magnify(e);
  draw();
});

const release = () => {
  if (!dragging) return;
  dragging = null;
  loupe.hidden = true;
  if (step === 'corners') {
    if (taps.length < 4) statusLine.textContent = tapMessage();
    else checkCorners();
  }
  draw();
};
overlay.addEventListener('pointerup', release);
overlay.addEventListener('pointercancel', release);

/** Shows what's under the finger, above the finger. */
function magnify(e: PointerEvent): void {
  const p = toFrame(e);
  const k = video.videoWidth / work.width;
  const span = work.width / 9;
  const c = loupe.getContext('2d')!;
  c.fillStyle = '#17392a';
  c.fillRect(0, 0, 240, 240);
  c.drawImage(video, (p.x - span / 2) * k, (p.y - span / 2) * k, span * k, span * k, 0, 0, 240, 240);
  c.strokeStyle = '#f2c14e';
  c.lineWidth = 3;
  c.beginPath();
  c.moveTo(120, 90); c.lineTo(120, 150);
  c.moveTo(90, 120); c.lineTo(150, 120);
  c.stroke();
  const s = $('stage').getBoundingClientRect();
  const x = e.clientX - s.left, y = e.clientY - s.top;
  loupe.style.left = `${Math.min(s.width - 124, Math.max(4, x - 60))}px`;
  loupe.style.top = `${y > 160 ? y - 155 : y + 45}px`;
  loupe.hidden = false;
}

function checkCorners(): void {
  const ordered = orderCorners(taps);
  const frame = grab();
  if (!ordered || !frame) {
    taps = [];
    statusLine.textContent = `Those 4 points don't make a board. ${tapMessage()}`;
    return;
  }
  corners = orient(frame, ordered, tracker?.chess ?? new Chess());
  go('check', 'Do the lines sit on the squares, with a1 at White’s left corner? Drag a corner to adjust it.');
}

// ---------- drawing on the picture ----------

function draw(): void {
  const r = video.getBoundingClientRect(), s = $('stage').getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  overlay.style.left = `${r.left - s.left}px`;
  overlay.style.top = `${r.top - s.top}px`;
  overlay.style.width = `${r.width}px`;
  overlay.style.height = `${r.height}px`;
  overlay.width = Math.round(r.width * dpr);
  overlay.height = Math.round(r.height * dpr);
  if (!work.width) return;
  const c = overlay.getContext('2d')!;
  const k = overlay.width / work.width;
  const dot = (p: Point) => {
    c.beginPath();
    c.arc(p.x * k, p.y * k, 9 * dpr, 0, 7);
    c.fillStyle = 'rgba(242,193,78,.45)';
    c.strokeStyle = '#f2c14e';
    c.lineWidth = 2.5 * dpr;
    c.fill();
    c.stroke();
  };
  if (step === 'corners') taps.forEach(dot);
  if (step !== 'check' && step !== 'play' || !corners) return;

  let h;
  try { h = step === 'play' && tracker ? tracker.mapping : homography(corners); } catch { return; }
  const at = (x: number, y: number) => { const p = project(h, x, y); return [p.x * k, p.y * k] as const; };
  const path = (points: [number, number][]) => {
    c.beginPath();
    points.forEach(([x, y], i) => (i ? c.lineTo(...at(x, y)) : c.moveTo(...at(x, y))));
  };
  c.strokeStyle = '#f2c14e';
  if (step === 'check') {
    c.lineWidth = 1.5 * dpr;
    for (let i = 0; i <= 8; i++) {
      path([[i, 0], [i, 8]]); c.stroke();
      path([[0, i], [8, i]]); c.stroke();
    }
    corners.forEach(dot);
    c.font = `700 ${17 * dpr}px system-ui`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineWidth = 4 * dpr;
    c.strokeStyle = '#12241b';
    c.fillStyle = '#fff';
    for (const [name, x, y] of [['a8', 0.5, 0.5], ['h8', 7.5, 0.5], ['h1', 7.5, 7.5], ['a1', 0.5, 7.5]] as const) {
      c.strokeText(name, ...at(x, y));
      c.fillText(name, ...at(x, y));
    }
    return;
  }
  c.lineWidth = 2 * dpr;
  path([[0, 0], [8, 0], [8, 8], [0, 8], [0, 0]]); c.stroke();
  const last = answer()?.move ?? lastMove();
  if (!last) return;
  if (answer()) {
    const mid = (sq: string) => at(sq.charCodeAt(0) - 96.5, 8.5 - Number(sq[1]));
    const [x0, y0] = mid(last.from), [x1, y1] = mid(last.to);
    const a = Math.atan2(y1 - y0, x1 - x0), head = 15 * dpr;
    c.lineWidth = 6 * dpr;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(x0, y0);
    c.lineTo(x1, y1);
    c.moveTo(x1 - head * Math.cos(a - 0.6), y1 - head * Math.sin(a - 0.6));
    c.lineTo(x1, y1);
    c.lineTo(x1 - head * Math.cos(a + 0.6), y1 - head * Math.sin(a + 0.6));
    c.stroke();
  }
  c.lineWidth = 3.5 * dpr;
  for (const sq of [last.from, last.to]) {
    const x = sq.charCodeAt(0) - 97, y = 8 - Number(sq[1]);
    path([[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1], [x, y]]); c.stroke();
  }
}
new ResizeObserver(draw).observe(video);

// ---------- the computer's moves ----------

interface Answer { move: Move; say: string }

let engine: Engine | null = null;
/** Chosen moves by position, so putting a piece back and forth doesn't change the plan. */
let answers = new Map<string, Answer>();
let thinking: { fen: string; abort: AbortController } | null = null;
let talk: Said[] = [];
let rejectedKey = ''; // don't keep knocking with a key that was turned down

const versus = () => settings.side !== 'none';
const computersTurn = () => !!tracker && versus() && !tracker.chess.isGameOver() && tracker.chess.turn() !== settings.side;
/** The move the player should now make for the computer. */
const answer = (): Answer | undefined => (computersTurn() ? answers.get(tracker!.chess.fen()) : undefined);

/** Depth used to judge the player's moves and the balance, whatever the level. */
const JUDGE_DEPTH = 12;

/** Starts whatever thinking the current position needs, and drops the rest. */
function think(): void {
  const { chess } = tracker!;
  const fen = chess.fen();
  if (thinking && (thinking.fen !== fen || !computersTurn())) {
    thinking.abort.abort();
    thinking = null;
  }
  if (!versus() || chess.isGameOver()) return;
  engine ??= new Engine(workerPort());
  if (!computersTurn()) {
    // Look at the position while the player thinks, to judge their move afterwards.
    if (settings.key) engine.analyse(fen, JUDGE_DEPTH, 1).catch(() => {});
    return;
  }
  const known = answers.get(fen);
  if (known) return tracker!.expect(known.move);
  if (thinking) return;
  const abort = new AbortController();
  thinking = { fen, abort };
  choose(new Chess(fen), chess.pgn(), abort.signal).then(a => {
    if (abort.signal.aborted) return;
    thinking = null;
    answers.set(fen, a);
    if (a.say) talk.push({ who: 'you', text: a.say });
    navigator.vibrate?.([40, 60, 40]);
    refresh();
    announce(`${instruct(a.move)} ${a.say}`);
  }).catch(() => {
    if (abort.signal.aborted) return;
    thinking = null;
    engine = null; // start a new one next time
    notice('The chess engine stopped. Tap Undo and play your move again, or reload the page.');
  });
}

async function choose(position: Chess, pgn: string, signal: AbortSignal): Promise<Answer> {
  const fen = position.fen();
  const { depth, count } = LEVELS[settings.level];
  const options = shortlist(await engine!.analyse(fen, depth, count), settings.level);
  if (!options.length) throw new Error('No moves');
  const first = options[0].moves[0];
  const plain: Answer = { move: position.moves({ verbose: true }).find(m => m.lan === first)!, say: '' };
  if (!settings.key || settings.key === rejectedKey || signal.aborted) return plain;

  const chess = new Chess();
  chess.loadPgn(pgn);
  const last = chess.history({ verbose: true }).at(-1);
  const before = last ? await engine!.analyse(last.before, JUDGE_DEPTH, 1) : [];
  const after = await engine!.analyse(fen, JUDGE_DEPTH, 1);
  if (signal.aborted) return plain;
  try {
    const reply = await askClaude(settings.key, {
      chess, options, standing: after[0] ?? options[0], talk,
      lost: judge(before, after),
      better: before.length ? toSan(last!.before, before[0].moves.slice(0, 1))[0] : undefined,
    }, signal);
    notice('');
    return reply;
  } catch (e) {
    if (signal.aborted) return plain;
    if (!(e instanceof ClaudeError)) console.error(e);
    else if (e.keyProblem) rejectedKey = settings.key;
    notice(`${e instanceof ClaudeError ? e.message : 'Claude couldn’t answer.'} The chess engine picked this move.`);
    return plain;
  }
}

/** Tells the player how to make the computer's move on the real board. */
function instruct(m: Move): string {
  const rank = m.from[1];
  if (m.isKingsideCastle()) return `I castle: move my king to g${rank} first, then my rook from h${rank} to f${rank}.`;
  if (m.isQueensideCastle()) return `I castle: move my king to c${rank} first, then my rook from a${rank} to d${rank}.`;
  const taken = m.isEnPassant() ? `Take your pawn off ${m.to[0]}${rank}, then move` : m.captured ? `Take your ${NAMES[m.captured]} off ${m.to}, then move` : 'Move';
  return `${taken} my ${NAMES[m.piece]} from ${m.from} to ${m.to}${m.promotion ? ` and swap it for a ${NAMES[m.promotion]}` : ''}.`;
}

// ---------- voice ----------

let lastSpoken = ''; // for "say that again"
let lastWarning = ''; // so a problem on the board is said once, not at every glance
let chatting: AbortController | null = null;

const LABELS = { off: 'Turn voice on', idle: 'Tap to talk', listening: 'Listening…', speaking: 'Tap to interrupt' };

const voice = new Voice({
  onState: state => {
    const b = $('talk-now');
    b.dataset.state = state;
    b.textContent = state === 'idle' && !voice.canListen ? 'Say that again' : LABELS[state];
    $('voice-off').hidden = state === 'off';
  },
  onHearing: text => { $('heard').textContent = `“${text}”`; },
  onHeard: heard,
  onInterrupt: () => { chatting?.abort(); chatting = null; },
  onProblem: notice,
});
if (settings.barge !== null) voice.bargeIn = settings.barge;
$<HTMLInputElement>('barge').checked = voice.bargeIn;
$<HTMLInputElement>('barge').onchange = e => {
  settings.barge = voice.bargeIn = (e.target as HTMLInputElement).checked;
  save();
};
// iPhones can't hear anything while they speak.
$('barge-row').hidden = isIOS() || !voice.canListen;

function voiceOn(): void {
  settings.voice = true;
  save();
  const hello = !voice.canListen ? 'Voice is on. This browser can’t listen, but I’ll read my moves aloud.'
    : settings.key ? 'Hi! I can hear you now.' : 'Voice is on. I’ll read my moves aloud.';
  if (!voice.canListen) notice('This browser can’t listen. Use Chrome or Safari to talk to Claude.');
  voice.enable();
  $('say').textContent = hello;
  if (!voice.canListen) announce(`${hello} ${tracker ? turnMessage() : ''}`);
}

$('talk-now').onclick = () => {
  if (!voice.enabled) return voiceOn();
  if (!voice.canListen && !voice.speaking) return voice.say(lastSpoken || turnMessage());
  voice.tap();
};
$('say').onclick = () => { if (voice.speaking) voice.tap(); };
$('voice-off').onclick = () => {
  chatting?.abort();
  chatting = null;
  settings.voice = false;
  save();
  voice.disable();
  $('heard').textContent = '';
};
document.addEventListener('visibilitychange', () => voice.visibility());

/** Says something about the game out loud and remembers it for "say that again". */
function announce(text: string): void {
  lastSpoken = text;
  voice.say(text);
}

/** Says a problem with the board once, until it changes. */
function warn(key: string, text: string): void {
  if (key === lastWarning) return;
  lastWarning = key;
  // If they are already talking, it is probably about this; the screen shows it too.
  if (voice.playerTalking) lastSpoken = text;
  else announce(text);
}

function heard(text: string): void {
  if (step !== 'play' || !tracker) return;
  $('heard').textContent = `You: ${text}`;
  const t = text.toLowerCase().replace(/[^a-z ]/g, '').trim();
  if (/^(stop|wait|quiet|be quiet|okay stop|stop talking)$/.test(t)) return voice.resume();
  if (/^(repeat( that)?|(can you )?(please )?(say|repeat) (that|it)( again)?|say again|what did you say)( please)?$/.test(t)) {
    return voice.say(lastSpoken || turnMessage());
  }
  if (!settings.key || settings.key === rejectedKey) {
    if (/\b(undo|take (that|it) back|take back)\b/.test(t)) return undo();
    return voice.say(settings.key ? 'Your Claude key isn’t working, so I can’t chat.' : 'I can only chat with a Claude key. You can add one at the bottom of the page.');
  }
  chat(text);
}

async function chat(text: string): Promise<void> {
  chatting?.abort();
  const { signal } = (chatting = new AbortController());
  const { chess } = tracker!;
  const fen = chess.fen();
  let written = '', unsaid = '';
  const speak = (part: string) => { if (!signal.aborted) voice.say(part); };
  // What was said stays in the conversation even if the answer is cut short.
  const earlier = [...talk];
  talk.push({ who: 'player', text });
  try {
    engine ??= new Engine(workerPort());
    const last = chess.history({ verbose: true }).at(-1);
    const [lines, before] = await Promise.all([
      chess.isGameOver() ? [] : engine.analyse(fen, JUDGE_DEPTH, 3),
      last ? engine.analyse(last.before, JUDGE_DEPTH, 1) : [],
    ]);
    if (signal.aborted) return;
    const copy = new Chess();
    copy.loadPgn(chess.pgn());
    const action = await chatWithClaude(settings.key, {
      chess: copy, lines, puzzled: tracker!.changed, text, talk: earlier, pending: answer()?.move,
      side: versus() ? (settings.side === 'w' ? 'b' : 'w') : undefined,
      lost: judge(before, lines),
      better: before.length ? toSan(last!.before, before[0].moves.slice(0, 1))[0] : undefined,
    }, delta => {
      if (signal.aborted) return;
      written += delta;
      $('say').textContent = written;
      const { ready, rest } = takeSentences(unsaid + delta);
      unsaid = rest;
      ready.forEach(speak);
    }, signal);
    if (signal.aborted) return;
    speak(unsaid);
    if (written) lastSpoken = written;
    notice('');
    // The board may have moved on while Claude was thinking.
    if (!action || tracker?.chess.fen() !== fen) return;
    if (action.kind === 'stay_quiet') {
      talk.pop();
      $('heard').textContent = '';
      voice.resume();
    } else if (action.kind === 'take_back') undo();
    else if (answer() && answer()!.move.lan !== action.move.lan) announce(instruct(answer()!.move));
    else if (tracker.changed) {
      tracker.play(action.move);
          refresh();
      if (!computersTurn()) announce(`Got it, ${describe(action.move)}.`);
    } else announce('I don’t see that on the board yet. Make the move and take your hand away.');
  } catch (e) {
    if (signal.aborted) return;
    if (!(e instanceof ClaudeError)) console.error(e);
    else if (e.keyProblem) rejectedKey = settings.key;
    const message = e instanceof ClaudeError ? e.message : 'Claude couldn’t answer.';
    notice(message);
    speak(message);
  } finally {
    if (written) talk.push({ who: 'you', text: signal.aborted ? `${written} (they cut you off)` : written });
    if (chatting?.signal === signal) chatting = null;
  }
}

// ---------- game ----------

const lastMove = (): Move | undefined => tracker?.chess.history({ verbose: true }).at(-1);

function describe(m: Move): string {
  const side = !versus() ? (m.color === 'w' ? 'White' : 'Black') : m.color === settings.side ? 'Your' : 'My';
  if (versus() && (m.isKingsideCastle() || m.isQueensideCastle())) return `${m.color === settings.side ? 'You' : 'I'} castled`;
  if (m.isKingsideCastle()) return `${side} castles kingside`;
  if (m.isQueensideCastle()) return `${side} castles queenside`;
  return `${side} ${NAMES[m.piece]} ${m.captured ? `takes ${NAMES[m.captured]} on` : 'to'} ${m.to}`
    + (m.promotion ? ` and becomes a ${NAMES[m.promotion]}` : '');
}

function turnMessage(): string {
  const { chess } = tracker!;
  if (chess.isCheckmate()) {
    if (versus()) return chess.turn() === settings.side ? 'Checkmate. I win this one. Good game!' : 'Checkmate. You win! Good game.';
    return `Checkmate. ${chess.turn() === 'w' ? 'Black' : 'White'} wins.`;
  }
  if (chess.isStalemate()) return 'Stalemate. It’s a draw.';
  if (chess.isDraw()) return 'It’s a draw.';
  if (versus()) {
    const mine = answer();
    if (mine) return instruct(mine.move);
    if (computersTurn()) return 'Let me think…';
    return `Your turn${chess.isCheck() ? '. You’re in check' : ''}.`;
  }
  return `${chess.turn() === 'w' ? 'White' : 'Black'} to move${chess.isCheck() ? ', in check' : ''}.`;
}

/** Redraws everything that depends on the game. */
function refresh(): void {
  const { chess } = tracker!;
  think();
  const next = answer();
  const last = next?.move ?? lastMove();
  moveLine.replaceChildren();
  if (last) {
    moveLine.append(`${last.from} – ${last.to}`);
    if (!next) {
      const small = document.createElement('small');
      small.textContent = describe(last);
      moveLine.append(small);
    }
  }
  moveLine.classList.toggle('todo', !!next);
  // Keep the comment up while the player thinks; it goes once they have moved.
  $('say').textContent = next?.say ?? (computersTurn() || !chess.history().length ? '' : $('say').textContent);
  if (step === 'play') statusLine.textContent = turnMessage();

  const cells = chess.board().flatMap((row, r) => row.map((piece, f) => {
    const cell = document.createElement('span');
    const name = 'abcdefgh'[f] + (8 - r);
    if ((r + f) % 2) cell.classList.add('d');
    if (name === last?.from || name === last?.to) cell.classList.add('last');
    if (piece) {
      cell.classList.add(piece.color);
      cell.textContent = `${GLYPHS[piece.type]}\uFE0E`;
    }
    return cell;
  }));
  $('board').replaceChildren(...(settings.side === 'b' ? cells.reverse() : cells));

  const sans = chess.history();
  $('moves').replaceChildren(...sans.filter((_, i) => i % 2 === 0).map((_, n) => {
    const li = document.createElement('li');
    for (const san of sans.slice(n * 2, n * 2 + 2)) {
      const s = document.createElement('span');
      s.textContent = san;
      li.append(s, ' ');
    }
    return li;
  }));
  $('moves').scrollTop = 1e6;

  const before = new Chess();
  sans.slice(0, -1).forEach(s => before.move(s));
  // The computer's own moves were asked for, so there is nothing to correct about them.
  const mine = versus() && chess.turn() === settings.side;
  fill('correct', sans.length && !mine ? before.moves({ verbose: true }).filter(m => m.san !== sans.at(-1)) : []);
  fill('missed', next ? [next.move] : computersTurn() ? [] : chess.moves({ verbose: true }));
  $<HTMLButtonElement>('undo').disabled = !sans.length;
  offer([]);
  draw();
}

function fill(id: string, moves: Move[]): void {
  const select = $<HTMLSelectElement>(id);
  select.disabled = !moves.length;
  select.replaceChildren(new Option(moves.length ? 'Pick a move' : 'No moves', ''),
    ...moves.map(m => new Option(`${m.san}  (${m.from}–${m.to})`, m.lan)));
}

const parse = (lan: string) => ({ from: lan.slice(0, 2), to: lan.slice(2, 4), promotion: (lan[4] || undefined) as PieceSymbol | undefined });

/** Shows moves as buttons; keeps them in place while the question stays the same. */
function offer(moves: Move[], label = (m: Move) => `${m.from} – ${m.to}`): void {
  const key = moves.map(m => m.lan).join();
  if (key === shown) return;
  shown = key;
  choices.replaceChildren(...moves.map(m => {
    const b = document.createElement('button');
    b.textContent = label(m);
    b.onclick = () => { tracker!.play(m); refresh(); };
    return b;
  }));
}

function say(message: string): void {
  statusLine.textContent = message;
  holdUntil = performance.now() + 4000;
}

function show(s: Status): void {
  if (s.kind === 'ready') lastWarning = '';
  switch (s.kind) {
    case 'move':
      navigator.vibrate?.(40);
      holdUntil = 0;
      lastWarning = '';
      refresh();
      if (tracker!.chess.isGameOver()) announce(turnMessage());
      return;
    case 'takeback':
      refresh();
      say(`${s.move.san} was taken back. ${turnMessage()}`);
      return;
    case 'different': {
      const { from, to } = answer()!.move;
      statusLine.textContent = `That looks like ${s.move.from} – ${s.move.to}. I wanted ${from} – ${to}: put it back and move that piece.`;
      warn(s.move.lan, statusLine.textContent);
      return;
    }
    case 'unsure':
      statusLine.textContent = 'Not sure what I saw. Which move was it?';
      warn('unsure', statusLine.textContent);
      return offer(s.options);
    case 'promotion':
      statusLine.textContent = 'What did the pawn become?';
      warn('promotion', statusLine.textContent);
      return offer(s.options, m => NAMES[m.promotion!]);
    case 'partial':
      offer([]);
      if (answer()) return void (statusLine.textContent = turnMessage());
      if (computersTurn()) return;
      statusLine.textContent = 'The board changed, but that isn’t a full move yet. Finish it, or put the pieces back.';
      return;
    case 'ready':
      offer([]);
      if (!tracker!.waiting && performance.now() > holdUntil) statusLine.textContent = turnMessage();
  }
}

setInterval(() => {
  if (document.hidden || step === 'intro') return;
  const frame = grab();
  if (step !== 'play' || !tracker || !frame) return;
  // Until the computer has chosen, a bumped piece could pass for its move.
  if (computersTurn() && !answer()) return;
  const status = tracker.push(frame, performance.now());
  if (status.kind !== 'moving') show(status);
}, FRAME_MS);

// ---------- buttons ----------

$('start').onclick = openCamera;
$('clear').onclick = $('redo').onclick = () => { taps = []; corners = null; go('corners', tapMessage()); };
$('rotate').onclick = () => { corners = rotateCorners(corners!, 1); draw(); };
$('confirm').onclick = () => {
  try {
    if (tracker) tracker.calibrate(corners!, work.width, work.height);
    else {
      tracker = new Tracker(corners!, work.width, work.height);
      answers = new Map();
      talk = [];
    }
    fresh = false;
  } catch {
    statusLine.textContent = 'Those corners don’t make a board. Tap them again.';
    return;
  }
  go('play', '');
  refresh();
  // This tap is what lets the phone make sound, so voice comes back on by itself.
  if (settings.voice && !voice.enabled) voiceOn();
};
function undo(): void {
  // Against the computer, go back to the player's own turn.
  const count = versus() && tracker!.chess.turn() === settings.side ? 2 : 1;
  const back: string[] = [];
  for (let i = 0; i < count; i++) {
    const m = tracker!.undo();
    if (m) back.push(`${m.to} – ${m.from}${m.captured ? ` (and the ${NAMES[m.captured]} it took)` : ''}`);
  }
  if (!back.length) return;
  $('say').textContent = '';
  refresh();
  statusLine.textContent = `Undone. Put the pieces back: ${back.join(', then ')}.`;
  voice.hush();
  announce(statusLine.textContent);
}
$('undo').onclick = undo;
$('fix').onclick = () => {
  const f = $('fixer');
  f.hidden = !f.hidden;
  $('fix').setAttribute('aria-expanded', String(!f.hidden));
};
for (const id of ['correct', 'missed'] as const) {
  $<HTMLSelectElement>(id).onchange = e => {
    const { value } = e.target as HTMLSelectElement;
    if (!value) return;
    if (id === 'correct') tracker!.correct(parse(value));
    else tracker!.play(parse(value));
    refresh();
    $('fix').click();
  };
}
$('recorner').onclick = () => { taps = []; corners = null; go('corners', `Make sure the board matches the position below first. ${tapMessage()}`); };
let armed = 0;
$('new').onclick = () => {
  // A second tap confirms, so a stray touch can't wipe the game.
  if (performance.now() - armed > 4000 && tracker!.chess.history().length) {
    armed = performance.now();
    say('Tap New game again to clear this game.');
    return;
  }
  armed = 0;
  // Where the board is now, in case the phone was bumped since the corners were set.
  const h = tracker!.mapping;
  corners = [[0, 0], [8, 0], [8, 8], [0, 8]].map(([x, y]) => project(h, x, y)) as Corners;
  thinking?.abort.abort();
  thinking = null;
  chatting?.abort();
  chatting = null;
  voice.hush();
  lastSpoken = lastWarning = $('heard').textContent = '';
  tracker = null;
  fresh = true;
  moveLine.replaceChildren();
  $('say').textContent = '';
  notice('');
  go('check', 'Set up the pieces for a new game. When your hands are off the board, tap Looks right.');
};

save();
