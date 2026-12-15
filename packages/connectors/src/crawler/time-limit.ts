import { runInNewContext } from 'node:vm';

/**
 * Runs synchronous code and interrupts it after `ms`. HTML parsing and Readability can be made to run
 * for minutes by a page built for it, and that would stop every other shop's sync in this process.
 * `vm` is used only for its timeout, which also stops functions called from inside; it is not a sandbox.
 */
export function withTimeLimit<T>(ms: number, fn: () => T): T {
  return runInNewContext('fn()', { fn }, { timeout: ms }) as T;
}

export const isTimeLimitError = (error: unknown): boolean =>
  (error as { code?: unknown } | undefined)?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
