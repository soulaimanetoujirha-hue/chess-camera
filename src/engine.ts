/** Anything that takes UCI commands and answers line by line: a Web Worker, or a process in tests. */
export interface Port {
  send(command: string): void;
  onLine(listener: (line: string) => void): void;
}

/** One of the engine's suggestions, best first. */
export interface Line {
  /** Moves in UCI notation, e.g. ["e2e4", "e7e5"]; the first is the suggestion itself. */
  moves: string[];
  /** Score in centipawns for the side to move. Forced mates are close to ±10000. */
  score: number;
  /** Moves until mate; negative when getting mated. */
  mate?: number;
}

export function workerPort(): Port {
  const base = new URL(`${import.meta.env.BASE_URL}engine/`, document.baseURI);
  const worker = new Worker(new URL('stockfish.js', base));
  let listener: (line: string) => void = () => {};
  worker.onmessage = e => String(e.data).split('\n').forEach(l => listener(l));
  return {
    send: command => worker.postMessage(command),
    onLine: l => { listener = l; },
  };
}

/** Slow phones stop here, whatever depth they reached. */
const THINK_MS = 1500;
const TIMEOUT_MS = 30_000;

export class Engine {
  private queue: Promise<unknown>;
  private lines = new Map<number, Line>();
  private waiting: { token: string; done: () => void } | null = null;
  private cache = new Map<string, Line[]>();

  constructor(private port: Port) {
    port.onLine(line => this.read(line));
    port.send('uci');
    this.queue = this.until('uciok');
    this.queue.catch(() => {}); // reported by the first analyse()
  }

  /** The best `count` moves in a position. Requests run one after the other. */
  analyse(fen: string, depth: number, count: number): Promise<Line[]> {
    const run = async () => {
      const key = `${fen}|${depth}|${count}`;
      const known = this.cache.get(key);
      if (known) return known;
      this.lines.clear();
      this.port.send(`setoption name MultiPV value ${count}`);
      this.port.send(`position fen ${fen}`);
      this.port.send(`go depth ${depth} movetime ${THINK_MS}`);
      await this.until('bestmove');
      const found = [...this.lines].sort(([a], [b]) => a - b).map(([, l]) => l);
      this.cache.set(key, found);
      if (this.cache.size > 40) this.cache.delete(this.cache.keys().next().value!);
      return found;
    };
    const result = this.queue.then(run);
    this.queue = result.catch(() => {});
    return result;
  }

  private until(token: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = null;
        reject(new Error('The chess engine did not answer'));
      }, TIMEOUT_MS);
      this.waiting = { token, done: () => { clearTimeout(timer); resolve(); } };
    });
  }

  private read(line: string): void {
    if (this.waiting && line.startsWith(this.waiting.token)) {
      const { done } = this.waiting;
      this.waiting = null;
      done();
      return;
    }
    const m = line.match(/^info .*?\bmultipv (\d+) score (cp|mate) (-?\d+) (?!lowerbound|upperbound).*?\bpv (.+)$/);
    if (!m) return;
    const value = Number(m[3]);
    const mate = m[2] === 'mate' ? value : undefined;
    this.lines.set(Number(m[1]), {
      moves: m[4].trim().split(' '),
      score: mate === undefined ? value : mate > 0 ? 10000 - mate : -10000 - mate,
      mate,
    });
  }
}
