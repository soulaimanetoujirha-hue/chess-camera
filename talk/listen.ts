import type { Recognition } from '../src/speech';

/** Claude's own speech-to-text, dressed up as the browser's recogniser. */
export function dictationRecogniser(d: Dictation): new () => Recognition {
  return class implements Recognition {
    lang = '';
    continuous = true;
    interimResults = true;
    onresult: Recognition['onresult'] = null;
    onerror: Recognition['onerror'] = null;
    onend: Recognition['onend'] = null;
    private settled = '';
    private stops: (() => void)[] = [];

    start(): void {
      const emit = (text: string) => { if (text.trim()) this.onresult?.({ results: [[{ transcript: text }]] }); };
      this.stops = [
        d.onPartial(({ text }) => emit(this.settled + text)),
        d.onFinal(({ text }) => { this.settled += text; emit(this.settled); }),
        d.onState(({ state, reason }) => { if (state === 'idle' && reason !== 'not_granted') this.onend?.(); }),
      ];
      // Nothing may come between the tap and this call.
      d.start({ language: 'en' }).catch((e: { code?: string }) => {
        const refused = ['not_granted', 'dismissed', 'unavailable', 'no_gesture'].includes(e.code ?? '');
        this.onerror?.({ error: refused ? 'not-allowed' : 'network' });
      });
    }

    abort(): void {
      this.stops.forEach(stop => stop());
      this.stops = [];
      d.stop().catch(() => {});
    }
  };
}
