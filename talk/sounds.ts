/** Short sounds made on the spot; there are no files to load. */
let ctx: AudioContext | null = null;

/** Call from a tap: phones keep a page silent until then. */
export function wake(): void {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
  } catch { /* no sound here */ }
}

function note(freq: number, at: number, length: number, type: OscillatorType = 'triangle', loud = 0.16, to = freq): void {
  if (!ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime + at;
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  o.frequency.exponentialRampToValueAtTime(to, t + length);
  g.gain.setValueAtTime(loud, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + length);
  o.connect(g).connect(ctx.destination);
  o.start(t);
  o.stop(t + length);
}

export const sounds = {
  move: () => note(520, 0, 0.07, 'triangle', 0.2, 300),
  capture: () => { note(380, 0, 0.08, 'square', 0.08, 160); note(700, 0.05, 0.08, 'triangle', 0.15, 320); },
  check: () => { note(880, 0, 0.1); note(1175, 0.1, 0.16); },
  blunder: () => { note(330, 0, 0.18, 'sawtooth', 0.09, 300); note(262, 0.18, 0.18, 'sawtooth', 0.09, 230); note(196, 0.36, 0.45, 'sawtooth', 0.09, 110); },
  mistake: () => { note(392, 0, 0.14, 'triangle', 0.14); note(294, 0.14, 0.25, 'triangle', 0.14); },
  great: () => { [523, 659, 784, 1047].forEach((f, i) => note(f, i * 0.08, 0.2)); },
  win: () => { [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => note(f, i * 0.11, 0.28)); },
  lose: () => { [392, 349, 311, 262].forEach((f, i) => note(f, i * 0.2, 0.34)); },
};
