import { Chess, type Move, type PieceSymbol } from 'chess.js';
import { homography, orderCorners, project, rotateCorners, type Corners, type Point } from './geometry';
import { orient } from './vision';
import { Tracker, type Status } from './tracker';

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
let holdUntil = 0; // keep a one-off message readable for a moment
let shown = ''; // what the choice buttons currently ask

function go(next: Step, message: string): void {
  step = next;
  document.body.dataset.step = next;
  document.body.toggleAttribute('data-playing', tracker !== null);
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
  const last = lastMove();
  if (!last) return;
  c.lineWidth = 3.5 * dpr;
  for (const sq of [last.from, last.to]) {
    const x = sq.charCodeAt(0) - 97, y = 8 - Number(sq[1]);
    path([[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1], [x, y]]); c.stroke();
  }
}
new ResizeObserver(draw).observe(video);

// ---------- game ----------

const lastMove = (): Move | undefined => tracker?.chess.history({ verbose: true }).at(-1);

function describe(m: Move): string {
  const side = m.color === 'w' ? 'White' : 'Black';
  if (m.isKingsideCastle()) return `${side} castles kingside`;
  if (m.isQueensideCastle()) return `${side} castles queenside`;
  return `${side} ${NAMES[m.piece]} ${m.captured ? `takes ${NAMES[m.captured]} on` : 'to'} ${m.to}`
    + (m.promotion ? ` and becomes a ${NAMES[m.promotion]}` : '');
}

function turnMessage(): string {
  const { chess } = tracker!;
  if (chess.isCheckmate()) return `Checkmate. ${chess.turn() === 'w' ? 'Black' : 'White'} wins.`;
  if (chess.isStalemate()) return 'Stalemate. It’s a draw.';
  if (chess.isDraw()) return 'It’s a draw.';
  return `${chess.turn() === 'w' ? 'White' : 'Black'} to move${chess.isCheck() ? ', in check' : ''}.`;
}

/** Redraws everything that depends on the game. */
function refresh(): void {
  const { chess } = tracker!;
  const last = lastMove();
  moveLine.replaceChildren();
  if (last) {
    const small = document.createElement('small');
    small.textContent = describe(last);
    moveLine.append(`${last.from} – ${last.to}`, small);
  }
  statusLine.textContent = turnMessage();

  $('board').replaceChildren(...chess.board().flatMap((row, r) => row.map((piece, f) => {
    const cell = document.createElement('span');
    const name = 'abcdefgh'[f] + (8 - r);
    if ((r + f) % 2) cell.classList.add('d');
    if (name === last?.from || name === last?.to) cell.classList.add('last');
    if (piece) {
      cell.classList.add(piece.color);
      cell.textContent = `${GLYPHS[piece.type]}\uFE0E`;
    }
    return cell;
  })));

  const sans = chess.history();
  $('moves').replaceChildren(...sans.filter((_, i) => i % 2 === 0).map((_, n) => {
    const li = document.createElement('li');
    for (const san of sans.slice(n * 2, n * 2 + 2)) {
      const s = document.createElement('span');
      s.textContent = san;
      li.append(s);
    }
    return li;
  }));
  $('moves').scrollTop = 1e6;

  const before = new Chess();
  sans.slice(0, -1).forEach(s => before.move(s));
  fill('correct', sans.length ? before.moves({ verbose: true }).filter(m => m.san !== sans.at(-1)) : []);
  fill('missed', chess.moves({ verbose: true }));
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
  switch (s.kind) {
    case 'move':
      navigator.vibrate?.(40);
      return refresh();
    case 'takeback':
      refresh();
      say(`${s.move.san} was taken back. ${turnMessage()}`);
      return;
    case 'unsure':
      statusLine.textContent = 'Not sure what I saw. Which move was it?';
      return offer(s.options);
    case 'promotion':
      statusLine.textContent = 'What did the pawn become?';
      return offer(s.options, m => NAMES[m.promotion!]);
    case 'partial':
      offer([]);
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
    else tracker = new Tracker(corners!, work.width, work.height);
  } catch {
    statusLine.textContent = 'Those corners don’t make a board. Tap them again.';
    return;
  }
  go('play', '');
  refresh();
};
$('undo').onclick = () => {
  const m = tracker!.undo();
  if (!m) return;
  refresh();
  statusLine.textContent = `Undone. Put the pieces back: ${m.to} – ${m.from}${m.captured ? ', and the captured piece too' : ''}.`;
};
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
  tracker = null;
  moveLine.replaceChildren();
  go('check', 'Set up the pieces for a new game. When your hands are off the board, tap Looks right.');
};
