/** The part of the Claude page runtime this page uses. */
interface SampleOptions {
  onText?(update: { text: string; delta: string }): void;
  signal?: AbortSignal;
  images?: Blob[];
  modelTier?: 'quick' | 'default' | 'complex';
  effort?: 'low' | 'medium' | 'high';
  cache?: false;
}
interface Sample {
  (input: string, options?: SampleOptions): Promise<{ text: string; truncated: boolean }>;
  json(input: string, options?: SampleOptions): Promise<unknown>;
  limits(): Promise<{ images?: unknown }>;
}
interface Tts { speak(text: string, options?: { language?: string; rate?: number }): Promise<void>; stop(): void }
interface Dictation {
  start(options?: { language?: string }): Promise<void>;
  stop(): Promise<void>;
  active(): boolean;
  onPartial(handler: (e: { text: string }) => void): () => void;
  onFinal(handler: (e: { text: string }) => void): () => void;
  onState(handler: (e: { state: string; reason?: string }) => void): () => void;
}
interface Permissions { state(name: string): unknown }
interface Window {
  claude?: { use(name: 'sample'): Promise<Sample | null>; use(name: 'tts'): Promise<Tts | null>; use(name: 'dictation'): Promise<Dictation | null>; use(name: 'permissions'): Promise<Permissions | null> };
}
