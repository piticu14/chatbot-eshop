import { AsyncLocalStorage } from 'node:async_hooks';
import { redact } from '@eshop-chat/contracts';

/**
 * Structured logs (guide B-11): one JSON object per line, with the request ID and tenant of the
 * request that wrote it. Every string goes through `redact()` (data-protection.md §6.3), and errors
 * are logged by type and code only: database errors carry query parameters, which include what the
 * shopper wrote.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogFields = Record<string, unknown>;

export interface LogContext {
  requestId?: string;
  /** Worker jobs: `<queue>:<job id>`. */
  jobId?: string;
  tenantId?: string;
  siteId?: string;
}

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MAX_STRING = 500;
const MAX_DEPTH = 4;

const storage = new AsyncLocalStorage<LogContext>();
let service = 'app';
let minimum: LogLevel = parseLevel(process.env.LOG_LEVEL);
let sink = (level: LogLevel, line: string) => {
  (LEVELS[level] >= LEVELS.warn ? process.stderr : process.stdout).write(`${line}\n`);
};

/** The `service` field of every line: `api`, `worker`. */
export function configureLogs(options: {
  service?: string;
  level?: LogLevel;
  /** For tests. */
  sink?: (level: LogLevel, line: string) => void;
}): void {
  if (options.service) service = options.service;
  if (options.level) minimum = options.level;
  if (options.sink) sink = options.sink;
}

/** Runs `fn` with these fields on every line it logs, also after `await`. */
export function withLogContext<T>(fields: LogContext, fn: () => T): T {
  return storage.run({ ...storage.getStore(), ...fields }, fn);
}

/** Adds fields to the current context, e.g. the tenant once the visitor token is verified. */
export function addLogContext(fields: LogContext): void {
  const store = storage.getStore();
  if (store) Object.assign(store, fields);
}

export function currentLogContext(): LogContext {
  return { ...storage.getStore() };
}

/** `trusted`: built here from error names and codes only, so not redacted (codes look like numbers). */
function write(
  level: LogLevel,
  msg: string,
  fields: LogFields = {},
  trusted: LogFields = {},
): void {
  if (LEVELS[level] < LEVELS[minimum]) return;
  const entry = {
    time: new Date().toISOString(),
    level,
    service,
    msg: redact(msg).slice(0, MAX_STRING),
    ...storage.getStore(),
    ...(clean(fields, 0, MAX_STRING) as LogFields),
    ...trusted,
  };
  sink(level, JSON.stringify(entry));
}

export const log = {
  debug: (msg: string, fields?: LogFields) => write('debug', msg, fields),
  info: (msg: string, fields?: LogFields) => write('info', msg, fields),
  warn: (msg: string, fields?: LogFields) => write('warn', msg, fields),
  error: (msg: string, fields?: LogFields) => write('error', msg, fields),
};

/** `TypeError < DatabaseError(23505)`: the error and its causes by type and code, no messages. */
export function errorChain(error: unknown): string {
  const codes: string[] = [];
  for (let e = error; e instanceof Error && codes.length < 5; e = e.cause) {
    codes.push('code' in e ? `${e.name}(${String(e.code)})` : e.name);
  }
  return codes.join(' < ') || 'unknown error';
}

/** Logs what failed without the error message. */
export function logError(context: string, error: unknown, fields?: LogFields): void {
  write('error', context, fields, { error: errorChain(error) });
}

function clean(value: unknown, depth: number, maxString: number): unknown {
  if (typeof value === 'string') return redact(value).slice(0, maxString);
  if (value === null || typeof value !== 'object') {
    return typeof value === 'bigint' ? String(value) : value;
  }
  if (value instanceof Error) return redact(errorChain(value));
  if (depth >= MAX_DEPTH) return '[nested]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => clean(v, depth + 1, maxString));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) out[k] = clean(v, depth + 1, maxString);
  }
  return out;
}

function parseLevel(value: string | undefined): LogLevel {
  return value && value in LEVELS ? (value as LogLevel) : 'info';
}

/** Redacts every string in a value, nested ones too; strings are cut at `maxString`. */
export function redactDeep(value: unknown, maxString = 4000): unknown {
  return clean(value, 0, maxString);
}
