import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { speakable, stripEcho, takeSentences, Voice, type VoiceState } from '../src/speech';

test('squares are spelled out for the voice', () => {
  expect(speakable('Move my knight from g8 to f6.')).toBe('Move my knight from G 8 to F 6.');
  expect(speakable('**Nice** a4 – a2')).toBe('Nice A 4, A 2');
});

test('sentences are spoken as soon as they are complete', () => {
  expect(takeSentences('Good move! Now I wor')).toEqual({ ready: ['Good move!'], rest: 'Now I wor' });
  expect(takeSentences('One. Two? Three.')).toEqual({ ready: ['One.', 'Two?'], rest: 'Three.' });
  expect(takeSentences('Nearly 1.5 pawns')).toEqual({ ready: [], rest: 'Nearly 1.5 pawns' });
});

describe('own voice', () => {
  const spoken = 'Move my knight from G 8 to F 6. I like this square a lot.';
  test('pure echo disappears', () => {
    expect(stripEcho('move my knight from g8 to f6', spoken)).toBe('');
    expect(stripEcho('i like this square', spoken)).toBe('');
  });
  test('the player talking over it is kept', () => {
    expect(stripEcho('move my knight from g8 wait why that one', spoken)).toBe('wait why that one');
  });
  test('nothing spoken, nothing removed', () => {
    expect(stripEcho('Is my queen safe?', '')).toBe('Is my queen safe?');
  });
});

// ---- stand-ins for the browser ----

class Mic {
  static all: Mic[] = [];
  static get open() { return Mic.all.filter(m => m.running); }
  running = false;
  continuous = false;
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  constructor() { Mic.all.push(this); }
  start() { this.running = true; }
  abort() { this.running = false; }
  hear(...parts: string[]) { this.onresult?.({ results: parts.map(transcript => [{ transcript }]) }); }
  end() { this.running = false; this.onend?.(); }
}
class Utterance { onend: (() => void) | null = null; onerror: (() => void) | null = null; constructor(readonly text: string) {} }
let playing: Utterance | null;
let spoken: string[];

function setUp(userAgent: string) {
  Mic.all = [];
  spoken = [];
  playing = null;
  vi.stubGlobal('window', { webkitSpeechRecognition: Mic, setTimeout: (f: () => void, ms: number) => setTimeout(f, ms) });
  vi.stubGlobal('document', { hidden: false });
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 5 });
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
  vi.stubGlobal('speechSynthesis', {
    getVoices: () => [], cancel: () => { playing = null; },
    speak: (u: Utterance) => { if (u.text.trim()) { playing = u; spoken.push(u.text); } },
  });
  const log = { heard: [] as string[], interrupts: 0, problems: [] as string[], state: 'off' as VoiceState };
  const voice = new Voice({
    onState: s => { log.state = s; }, onHearing: () => {}, onHeard: t => log.heard.push(t),
    onInterrupt: () => { log.interrupts++; }, onProblem: p => log.problems.push(p),
  });
  return { voice, log };
}
const finish = () => { const u = playing!; playing = null; u.onend?.(); };

beforeEach(() => { vi.useFakeTimers({ now: 1e9 }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Safari';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16) Chrome';
const DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) Chrome';

test('phone: never listens while speaking, then opens a new microphone', () => {
  const { voice, log } = setUp(IPHONE);
  voice.enable();
  expect(Mic.open).toHaveLength(1); // at once, while the tap still counts
  expect(log.state).toBe('listening');
  const first = Mic.open[0];
  voice.say('My move.');
  expect(Mic.open).toHaveLength(0);
  finish();
  expect(Mic.open).toHaveLength(1);
  expect(Mic.open[0]).not.toBe(first);
});

test('waits for a pause, then hands over the whole sentence once', () => {
  const { voice, log } = setUp(IPHONE);
  voice.enable();
  const mic = Mic.open[0];
  mic.hear('why did');
  vi.advanceTimersByTime(900);
  mic.hear('why did', ' you move the knight');
  vi.advanceTimersByTime(1000);
  expect(log.heard).toEqual([]);
  vi.advanceTimersByTime(500);
  expect(log.heard).toEqual(['why did you move the knight']);
  mic.end();
  vi.advanceTimersByTime(2000);
  expect(log.heard).toHaveLength(1);
  expect(Mic.open).toHaveLength(1);
});

test('a tap cuts the speech off, drops the rest and listens', () => {
  const { voice, log } = setUp(IPHONE);
  voice.enable();
  voice.say('One.');
  voice.say('Two.');
  voice.tap();
  expect(playing).toBeNull();
  expect(log.interrupts).toBe(1);
  expect(Mic.open).toHaveLength(1);
  vi.advanceTimersByTime(20_000);
  expect(spoken).toEqual(['One.']);
});

test('Android: closes the microphone after a quiet spell, and a tap opens it', () => {
  const { voice, log } = setUp(ANDROID);
  voice.enable();
  for (let i = 0; i < 4 && Mic.open.length; i++) { // Chrome ends each session after some silence
    vi.advanceTimersByTime(5000);
    Mic.open[0].end();
    vi.advanceTimersByTime(300);
  }
  expect(log.state).toBe('idle');
  expect(Mic.all.length).toBeLessThanOrEqual(3);
  voice.tap();
  expect(log.state).toBe('listening');
});

test('Android: takes only the latest of its repeated results, and does not beep before the answer', () => {
  const { voice, log } = setUp(ANDROID);
  voice.enable();
  Mic.open[0].hear('is my', 'is my queen safe');
  Mic.open[0].end();
  vi.advanceTimersByTime(3000);
  expect(log.heard).toEqual(['is my queen safe']);
  expect(Mic.open).toHaveLength(0);
  voice.say('Yes it is.');
  finish();
  expect(Mic.open).toHaveLength(1);
});

test('desktop: talking over it interrupts, its own echo does not', () => {
  const { voice, log } = setUp(DESKTOP);
  voice.enable();
  vi.advanceTimersByTime(2000);
  voice.say('Move my knight from g8 to f6.');
  const mic = Mic.open[0];
  mic.hear('move my knight from');
  expect(log.interrupts).toBe(0);
  mic.hear('move my knight from g8 hold on why');
  expect(log.interrupts).toBe(1);
  expect(playing).toBeNull();
  vi.advanceTimersByTime(1000);
  mic.hear('move my knight from g8 hold on why the knight'); // echo still in the transcript
  vi.advanceTimersByTime(5000);
  expect(log.heard).toEqual(['hold on why the knight']);
  Mic.open[0].hear('move my knight from'); // and forgotten afterwards
  vi.advanceTimersByTime(5000);
  expect(log.heard[1]).toBe('move my knight from');
});

test('carries on when the browser never reports the end of an utterance', () => {
  const { voice } = setUp(IPHONE);
  voice.enable();
  voice.say('Hello');
  voice.say('Next.');
  vi.advanceTimersByTime(10_000);
  expect(spoken).toEqual(['Hello', 'Next.']);
});

test('gives up politely when the microphone is blocked or keeps closing', () => {
  const blocked = setUp(IPHONE);
  blocked.voice.enable();
  Mic.open[0].onerror?.({ error: 'not-allowed' });
  vi.advanceTimersByTime(5000);
  expect(blocked.log.problems[0]).toMatch(/blocked/);
  expect(Mic.open).toHaveLength(0);

  const flaky = setUp(IPHONE);
  flaky.voice.enable();
  for (let i = 0; i < 8 && Mic.open.length; i++) { Mic.open[0].end(); vi.advanceTimersByTime(300); }
  expect(flaky.log.problems[0]).toMatch(/keeps closing/);
  expect(Mic.all.length).toBeLessThanOrEqual(5);
});

test('never talks over the player, and says it afterwards instead', () => {
  const { voice, log } = setUp(IPHONE);
  voice.enable();
  Mic.open[0].hear('i played');
  voice.say('My move.');
  expect(spoken).toEqual([]);
  Mic.open[0].hear('i played d4');
  vi.advanceTimersByTime(1400);
  expect(log.heard).toEqual(['i played d4']);
  expect(spoken).toEqual(['My move.']);
});

test('a refusal after it has worked only means: tap again', () => {
  const { voice, log } = setUp(IPHONE);
  voice.enable();
  Mic.open[0].hear('e4');
  vi.advanceTimersByTime(1700);
  Mic.open[0].onerror?.({ error: 'not-allowed' });
  expect(log.problems).toEqual([]);
  expect(log.state).toBe('idle');
  voice.tap();
  expect(log.state).toBe('listening');
});

test('switching off silences everything', () => {
  const { voice, log } = setUp(IPHONE);
  voice.enable();
  voice.disable();
  voice.say('Not this.');
  vi.advanceTimersByTime(20_000);
  expect(spoken).toEqual([]);
  expect(Mic.open).toHaveLength(0);
  expect(log.state).toBe('off');
});
