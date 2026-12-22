import { spawn } from 'node:child_process';
import type { Port } from '../src/engine';

/** Runs the same engine file the browser uses, as a Node process. */
export function processPort(): Port & { stop(): void } {
  const child = spawn(process.execPath, ['public/engine/stockfish.js'], { stdio: ['pipe', 'pipe', 'inherit'] });
  let listener: (line: string) => void = () => {};
  let rest = '';
  child.stdout.on('data', data => {
    const lines = (rest + data).split('\n');
    rest = lines.pop()!;
    lines.forEach(l => listener(l.trim()));
  });
  return {
    send: command => child.stdin.write(`${command}\n`),
    onLine: l => { listener = l; },
    stop: () => child.kill(),
  };
}
