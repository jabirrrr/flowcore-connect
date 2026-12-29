import { printable } from './protocol.js';

export type Log = (line: string) => void;

/** Writes one line. A broken log is no reason to stop the app, not even one that fails later. */
export function writeLine(line: string, log: Log = console.log): void {
  try {
    const done: unknown = log(`[flowcore] ${printable(line)}`);
    Promise.resolve(done).catch(() => {});
  } catch {
    // Nothing else can be told either.
  }
}

/** Why something failed. An app can throw anything, also nothing. */
export const reasonIn = (error: unknown): string =>
  printable(
    error instanceof Error ? String(error.message) : 'something in the app failed without saying why',
  );
