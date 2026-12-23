import type { Recognition } from '../src/speech';

/**
 * Claude's own speech-to-text, dressed up as the browser's recogniser. It may
 * only be started by a tap but can then run for an hour, so it is started once
 * and stays on: "abort" just stops paying attention, "start" pays attention again.
 */
export function openEars(d: Dictation, whileIgnoring: (text: string) => void): { Recogniser: new () => Recognition; close(): void } {
  let current: Recognition | null = null;
  let settled = '';
  /** A phrase is being spoken that began before we paid attention; skip it to its end. */
  let skipping = false;
  let partial = '';

  const emit = (text: string) => { if (text.trim()) current?.onresult?.({ results: [[{ transcript: text }]] }); };
  d.onPartial(({ text }) => {
    partial = text;
    if (!current) return whileIgnoring(text);
    if (!skipping) emit(settled + text);
  });
  d.onFinal(({ text }) => {
    partial = '';
    if (!current) return whileIgnoring(text);
    if (skipping) { skipping = false; return; }
    settled += text;
    emit(settled);
  });
  d.onState(({ state, reason }) => {
    if (state !== 'idle') return;
    partial = '';
    if (reason === 'not_granted' || reason === 'unavailable') current?.onerror?.({ error: 'not-allowed' });
    else current?.onend?.();
  });

  class Recogniser implements Recognition {
    lang = '';
    continuous = true;
    interimResults = true;
    onresult: Recognition['onresult'] = null;
    onerror: Recognition['onerror'] = null;
    onend: Recognition['onend'] = null;

    start(): void {
      current = this;
      settled = '';
      skipping = partial !== '';
      if (d.active()) return;
      // Nothing may come between the tap and this call.
      d.start({ language: 'en' }).catch((e: { code?: string }) => {
        if (current !== this || e.code === 'stopped') return;
        const refused = ['not_granted', 'dismissed', 'unavailable', 'no_gesture'].includes(e.code ?? '');
        this.onerror?.({ error: refused ? 'not-allowed' : 'network' });
      });
    }

    abort(): void { if (current === this) current = null; }
  }
  return { Recogniser, close: () => { current = null; d.stop().catch(() => {}); } };
}
