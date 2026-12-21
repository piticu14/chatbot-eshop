import {
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { configureLogs, type LogLevel } from './log.ts';
import { startTracing } from './setup.ts';

/** Test support, imported as `@eshop-chat/observability/testing`. */

export interface CapturedSpans {
  spans(): ReadableSpan[];
  byName(name: string): ReadableSpan[];
  reset(): void;
}

let captured: CapturedSpans | undefined;

/** Registers an in-memory tracer provider once per test file (the global provider is set once). */
export function captureSpans(): CapturedSpans {
  if (captured) return captured;
  const memory = new InMemorySpanExporter();
  startTracing([new SimpleSpanProcessor(memory)]);
  captured = {
    spans: () => memory.getFinishedSpans(),
    byName: (name) => memory.getFinishedSpans().filter((s) => s.name === name),
    reset: () => memory.reset(),
  };
  return captured;
}

export interface CapturedLogs {
  entries: { level: LogLevel; [field: string]: unknown }[];
  messages(level?: LogLevel): string[];
  reset(): void;
}

/** Sends log lines to memory instead of stdout and stderr. */
export function captureLogs(): CapturedLogs {
  const entries: CapturedLogs['entries'] = [];
  configureLogs({ level: 'debug', sink: (_level, line) => entries.push(JSON.parse(line)) });
  return {
    entries,
    messages: (level) =>
      entries.filter((e) => !level || e.level === level).map((e) => String(e.msg)),
    reset: () => {
      entries.length = 0;
    },
  };
}
