/** Text as it should be spoken: "e4" becomes "E 4", so it isn't read as a word. */
export function speakable(text: string): string {
  return text
    .replace(/[*_`#]/g, '')
    .replace(/\b([a-h])([1-8])\b/g, (_, f: string, r: string) => `${f.toUpperCase()} ${r}`)
    .replace(/\s*[–—]\s*/g, ', ')
    .trim();
}

/** Cuts complete sentences off the front of a growing text; the rest stays for later. */
export function takeSentences(text: string): { ready: string[]; rest: string } {
  const ready: string[] = [];
  let rest = text;
  for (let m; (m = rest.match(/^\s*(.+?[.!?…]+["”’)]*)\s+(?=\S)/s)); rest = rest.slice(m[0].length)) ready.push(m[1]);
  return { ready, rest };
}

const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\b([a-h]) ([1-8])\b/g, '$1$2').split(/\s+/).filter(Boolean);

/**
 * Removes our own voice from what the microphone heard: runs of three or more
 * words that were just spoken, or everything if nothing else is left.
 */
export function stripEcho(heard: string, spoken: string): string {
  const a = words(heard), b = words(spoken);
  if (!b.length) return heard.trim();
  const own = new Set(b);
  if (a.every(w => own.has(w))) return '';
  const kept: string[] = [];
  for (let i = 0; i < a.length;) {
    let run = 0;
    for (let j = 0; j < b.length; j++) {
      let k = 0;
      while (i + k < a.length && j + k < b.length && a[i + k] === b[j + k]) k++;
      run = Math.max(run, k);
    }
    if (run >= 3) i += run;
    else kept.push(a[i++]);
  }
  return kept.join(' ');
}

export type VoiceState = 'off' | 'idle' | 'listening' | 'speaking';

// Browsers still ship recognition under a prefix, and TypeScript doesn't know it.
export interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}

/** Something better than the browser's own voice, when the page has it. */
export interface Speaker { speak(text: string): Promise<unknown>; stop(): void }

export interface VoiceOptions {
  /** Asked before each sentence; undefined means use the browser's voice. */
  speaker?(): Speaker | undefined;
  /** Another way to listen than the browser's own; null means there is none. */
  recogniser?(): (new () => Recognition) | null | undefined;
  /** True if the microphone may only be opened by a tap, every time. */
  needsTap?(): boolean;
  /** Never close the microphone just because it has been quiet for a while. */
  alwaysOpen?: boolean;
  /** The microphone may still be delivering our own voice just after we stop speaking. */
  echoes?(): boolean;
  /** How the browser's voice should sound. */
  tone?(): { voice?: string; rate: number; pitch: number };
  /** The microphone isn't allowed. Without this, a message goes to onProblem. */
  onBlocked?(): void;
  onState(state: VoiceState): void;
  /** Words as they come in, to show that something is being heard. */
  onHearing(text: string): void;
  /** Something complete was said to us. */
  onHeard(text: string): void;
  /** Speech started while we were talking; whatever we were saying is dropped. */
  onInterrupt(): void;
  onProblem(message: string): void;
}

export const isIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
export const isAndroid = () => /Android/.test(navigator.userAgent);

const recognizer = (): (new () => Recognition) | undefined => {
  const w = window as unknown as Record<string, new () => Recognition>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

/** Silence after the last word that means "your turn". */
const PAUSE_MS = 1300;
/** How long after we stop talking our own voice can still turn up in what is heard. */
const ECHO_MS = 1500;
/** Android beeps each time the microphone opens, so there it closes again after this much quiet. */
const ANDROID_WINDOW_MS = 12_000;

/**
 * A spoken conversation with the browser's own speech tools: speaks what it is
 * given, and listens whenever it isn't speaking.
 */
export class Voice {
  /** Keep listening while speaking, so the player can cut in by voice. Needs a browser that can do both. */
  bargeIn = !isIOS() && !isAndroid();
  get canListen(): boolean { return !!this.recogniser(); }

  private on = false;
  private queue: string[] = [];
  private utterance: { onend: unknown; onerror: unknown } | null = null; // kept, or some browsers drop it mid-sentence
  private watchdog = 0;
  private recent: { text: string; until: number }[] = [];
  private mic: Recognition | null = null;
  private micStarted = 0;
  private failures = 0;
  private restart = 0;
  private pause = 0;
  private heard = '';
  private openUntil = 0;
  private cancelled = 0;

  /** The microphone has worked before, so a refusal only means "not without a tap". */
  private worked = false;
  private retries = 0;

  constructor(private opt: VoiceOptions) {}

  private recogniser(): (new () => Recognition) | null | undefined {
    const own = this.opt.recogniser?.();
    return own === undefined ? recognizer() : own;
  }

  get enabled(): boolean { return this.on; }
  get speaking(): boolean { return this.utterance !== null; }
  /** The player is in the middle of a sentence. */
  get playerTalking(): boolean { return this.heard !== ''; }

  /**
   * Must be called from a tap, and opens the microphone at once: browsers refuse
   * it if anything, such as a spoken greeting, comes between the tap and it.
   */
  enable(): void {
    this.on = true;
    this.failures = 0;
    // Phones also want a tap before the first sound; this silent one is it.
    if (!this.opt.speaker?.()) {
      const silent = new SpeechSynthesisUtterance(' ');
      silent.volume = 0;
      speechSynthesis.speak(silent);
    }
    this.listen(true);
  }

  disable(): void {
    this.on = false;
    this.hush();
    this.closeMic();
    this.report();
  }

  /** Adds something to say, after whatever is being said now, by us or by the player. */
  say(text: string): void {
    const t = speakable(text);
    if (!this.on || !t) return;
    this.queue.push(t);
    if (!this.utterance) this.next();
  }

  /** Stops talking at once and forgets the rest. */
  hush(): void {
    this.queue = [];
    clearTimeout(this.watchdog);
    const soon = Date.now() + ECHO_MS;
    for (const r of this.recent) r.until = Math.min(r.until, soon);
    if (this.utterance) {
      this.utterance.onend = this.utterance.onerror = null;
      this.utterance = null;
      this.silence();
    }
  }

  /** The talk button: cuts us off if we're talking, and opens the microphone. */
  tap(): void {
    if (!this.on) return;
    if (this.speaking) {
      this.hush();
      this.opt.onInterrupt();
    }
    this.failures = this.retries = 0;
    this.listen(true);
  }

  /** Goes back to listening when there is nothing to say in reply. */
  resume(): void {
    if (this.on && !this.speaking && !this.mic) this.listen();
  }

  private silence(): void {
    this.opt.speaker?.()?.stop();
    speechSynthesis.cancel();
    this.cancelled = Date.now();
  }

  private next(): void {
    // Never talk over the player; flush() continues once they are done.
    if (this.playerTalking) { this.utterance = null; return; }
    const speaker = this.opt.speaker?.();
    // A good speaker sounds better with the whole text in one go.
    const text = speaker ? this.queue.splice(0).join(' ') : this.queue.shift();
    if (!text) {
      this.utterance = null;
      // A fresh recogniser every time: iPhones go deaf after playing sound.
      if (!this.mic) this.listen();
      else {
        this.keepOpen();
        // Then start clean, so our own words don't linger in what is heard.
        clearTimeout(this.restart);
        this.restart = window.setTimeout(() => {
          if (this.heard || this.speaking || !this.mic) return;
          this.closeMic();
          this.openMic();
        }, ECHO_MS);
      }
      this.report();
      return;
    }
    if (this.bargeIn) { if (!this.mic) this.listen(); }
    else this.closeMic();

    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    const tone = this.opt.tone?.();
    const voice = pickVoice(tone?.voice);
    if (voice) u.voice = voice;
    if (tone) [u.rate, u.pitch] = [tone.rate, tone.pitch];
    const length = 2500 + text.length * 110;
    const entry = { text, until: Infinity };
    this.recent = [...this.recent.filter(r => r.until > Math.min(Date.now(), this.micStarted)), entry];
    const done = () => {
      if (this.utterance !== u) return;
      clearTimeout(this.watchdog);
      entry.until = Date.now() + ECHO_MS;
      this.next();
    };
    u.onend = u.onerror = done;
    this.utterance = u;
    this.report();
    // Browsers can lose an utterance that starts right after a cancel.
    const wait = Math.max(0, 150 - (Date.now() - this.cancelled));
    const start = () => {
      if (this.utterance !== u) return;
      if (speaker) speaker.speak(text).then(done, () => { if (this.utterance === u) speechSynthesis.speak(u); });
      else speechSynthesis.speak(u);
    };
    if (wait) setTimeout(start, wait);
    else start();
    // ...and sometimes never say that they finished.
    this.watchdog = window.setTimeout(() => { this.silence(); done(); }, length + wait + (speaker ? 12_000 : 0));
  }

  private keepOpen(): void { this.openUntil = isAndroid() && !this.opt.alwaysOpen ? Date.now() + ANDROID_WINDOW_MS : Infinity; }

  private listen(tapped = false): void {
    this.keepOpen();
    this.openMic(tapped);
  }

  private openMic(tapped = false): void {
    clearTimeout(this.restart);
    const Recogniser = this.recogniser();
    if (!this.on || this.mic || !Recogniser || document.hidden || (this.opt.needsTap?.() && !tapped)) return this.report();
    const mic = new Recogniser();
    mic.lang = 'en-US';
    mic.interimResults = true;
    mic.continuous = !isAndroid(); // Android repeats itself in continuous mode
    mic.onresult = e => {
      if (this.mic !== mic) return;
      this.worked = true;
      this.retries = 0;
      const all = Array.from(e.results, r => r[0].transcript);
      this.hearing((isAndroid() ? all.at(-1)! : all.join(' ')).replace(/\s+/g, ' '));
    };
    mic.onerror = e => {
      if (this.mic !== mic) return;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
if (this.worked) this.retry();
        else if (this.opt.onBlocked) { this.stopListening(''); this.opt.onBlocked(); }
        else this.stopListening('The microphone is blocked. Allow it for this page in your browser settings. I’ll keep talking.');
      } else if (e.error === 'audio-capture') this.stopListening('No microphone found. I’ll keep talking.');
      else if (e.error === 'network') this.stopListening('Speech recognition needs an internet connection. Tap Talk to try again.');
    };
    mic.onend = () => {
      if (this.mic !== mic) return;
      this.mic = null;
      const said = !!this.heard;
      this.flush();
      // Ending at once, again and again, means it isn't going to work.
      this.failures = Date.now() - this.micStarted < 700 ? this.failures + 1 : 0;
      if (this.failures >= 5) return this.stopListening('Your browser keeps closing the microphone. Tap Talk to try again.');
      if (this.on && Date.now() < this.openUntil && (this.bargeIn || !this.speaking) && !(said && isAndroid())) {
        this.restart = window.setTimeout(() => this.openMic(), 300);
      }
      this.report();
    };
    this.mic = mic;
    this.micStarted = Date.now();
    this.heard = '';
    try { mic.start(); } catch { this.mic = null; }
    this.report();
  }

  /** Refused although it worked before: try again by itself, then wait for a tap. */
  private retry(): void {
    this.closeMic();
    if (++this.retries > 3) { this.openUntil = 0; return this.report(); }
    this.restart = window.setTimeout(() => { if (this.bargeIn || !this.speaking) this.openMic(); }, 1200);
    this.report();
  }

  private stopListening(message: string): void {
    this.openUntil = 0;
    this.closeMic();
    this.report();
    if (message) this.opt.onProblem(message);
    if (this.queue.length && !this.utterance) this.next();
  }

  private closeMic(): void {
    clearTimeout(this.restart);
    clearTimeout(this.pause);
    this.heard = '';
    const { mic } = this;
    this.mic = null;
    if (!mic) return;
    mic.onresult = mic.onerror = mic.onend = null;
    try { mic.abort(); } catch { /* already closed */ }
  }

  private hearing(raw: string): void {
    // Only what was said since this microphone session began can be in it.
    const tail = this.opt.echoes?.() && Date.now() < this.micStarted + 3000;
    const own = this.bargeIn || tail ? this.recent.filter(r => r.until > this.micStarted).map(r => r.text).join(' ') : '';
    const text = stripEcho(raw, own);
    if (!text) return;
    if (this.speaking) {
      // One stray word may be a misheard echo; two, or a clear "stop", is a person.
      if (words(text).length < 2 && !/^(stop|wait|claude|hey|no|okay|quiet)$/i.test(text)) return;
      this.hush();
      this.opt.onInterrupt();
      this.report();
    }
    this.heard = text;
    this.keepOpen();
    this.opt.onHearing(text);
    clearTimeout(this.pause);
    // Our own pause detection: browsers disagree on when a result is final.
    this.pause = window.setTimeout(() => this.flush(), PAUSE_MS);
  }

  private flush(): void {
    clearTimeout(this.pause);
    const text = this.heard;
    this.heard = '';
    if (!text) return;
    if (this.mic) {
      // Start over, or the next sentence would arrive glued to this one.
      this.closeMic();
      // Not on Android: an answer usually follows, and each opening beeps.
      if (!isAndroid()) this.restart = window.setTimeout(() => { if (this.bargeIn || !this.speaking) this.openMic(); }, 300);
    }
    this.report();
    this.opt.onHeard(text);
    if (this.queue.length && !this.utterance) this.next();
  }

  /** Call when the page is hidden or shown again. */
  visibility(): void {
    if (!this.on) return;
    if (document.hidden) { this.hush(); this.closeMic(); }
    else this.listen();
    this.report();
  }

  private report(): void {
    this.opt.onState(!this.on ? 'off' : this.speaking ? 'speaking' : this.mic ? 'listening' : 'idle');
  }
}

export const englishVoices = () => speechSynthesis.getVoices().filter(v => /^en\b/i.test(v.lang));

/** The nicest English voice on the device; novelty voices are why "the first one" won't do. */
function pickVoice(wanted?: string): SpeechSynthesisVoice | undefined {
  const english = englishVoices();
  return english.find(v => v.name === wanted)
    ?? english.find(v => /natural|neural|premium|enhanced|siri/i.test(v.name))
    ?? english.find(v => /google us english|samantha|daniel/i.test(v.name))
    ?? english.find(v => v.default);
}
