import {
  type Attributes,
  type Context,
  context,
  createContextKey,
  type Span,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import { errorChain, redactDeep } from './log.ts';

/**
 * Traces (guide B-11, ADR 0012): plain OpenTelemetry spans with Langfuse's attribute names. Without
 * a tracer provider (tests, CI, no Langfuse keys) every call here is a no-op. Only spans of this
 * tracer are exported to Langfuse (`setup.ts`).
 *
 * Bodies (the question, the answer, tool arguments, search queries) are added only to traces chosen
 * by `TRACE_BODY_SAMPLE_RATE`, and redacted. Tokens, cost, latency and statuses are always there.
 */

export const TRACER_NAME = 'eshop-chat';

export type ObservationType = 'span' | 'agent' | 'generation' | 'tool' | 'retriever';

/** Langfuse attribute names (langfuse.com/integrations/native/opentelemetry, property mapping). */
export const ATTR = {
  type: 'langfuse.observation.type',
  input: 'langfuse.observation.input',
  output: 'langfuse.observation.output',
  level: 'langfuse.observation.level',
  statusMessage: 'langfuse.observation.status_message',
  model: 'langfuse.observation.model.name',
  modelParameters: 'langfuse.observation.model.parameters',
  usage: 'langfuse.observation.usage_details',
  cost: 'langfuse.observation.cost_details',
  completionStart: 'langfuse.observation.completion_start_time',
  metadata: 'langfuse.observation.metadata',
  traceName: 'langfuse.trace.name',
  traceMetadata: 'langfuse.trace.metadata',
  tags: 'langfuse.trace.tags',
  session: 'langfuse.session.id',
} as const;

/**
 * Who a trace belongs to. Copied onto every span of the trace when it starts (`setup.ts`), so
 * Langfuse can filter by tenant. Mutable: the conversation is known only after the answer started.
 * Never a visitor ID or customer ID (data-protection.md §6.6).
 */
export interface TraceScope {
  tenantId: string;
  siteId: string;
  requestId?: string | undefined;
  /** Our conversation ID. */
  sessionId?: string | undefined;
  /** Whether this trace may carry (redacted) bodies. */
  sampled: boolean;
}

const SCOPE = createContextKey('eshop-chat.trace-scope');

export function traceScopeOf(ctx: Context = context.active()): TraceScope | undefined {
  return ctx.getValue(SCOPE) as TraceScope | undefined;
}

/** True for a share `rate` (0–1) of calls. */
export function sampleBodies(rate: number, random: () => number = Math.random): boolean {
  return rate > 0 && random() < rate;
}

const tracer = () => trace.getTracer(TRACER_NAME);

export type TraceContext = Context;
export type { Span };

/** The current trace context, to run later work (a stream, a callback) inside the same trace. */
export function activeTraceContext(): Context {
  return context.active();
}

export function withTraceContext<T>(ctx: Context, fn: () => T): T {
  return context.with(ctx, fn);
}

export function startObservation(
  name: string,
  type: ObservationType,
  attributes: Attributes = {},
  parent: Context = context.active(),
): Span {
  return tracer().startSpan(name, { attributes: { [ATTR.type]: type, ...attributes } }, parent);
}

/** Starts the root observation of a trace; run the work inside the returned context. */
export function startTrace(
  name: string,
  scope: TraceScope,
  parent: Context = context.active(),
): { span: Span; context: Context } {
  const ctx = parent.setValue(SCOPE, scope);
  const span = startObservation(name, 'agent', { [ATTR.traceName]: name }, ctx);
  return { span, context: trace.setSpan(ctx, span) };
}

/** Runs `fn` inside a child observation; marks it failed when `fn` throws. */
export async function inObservation<T>(
  name: string,
  type: ObservationType,
  fn: (span: Span) => Promise<T>,
  attributes?: Attributes,
): Promise<T> {
  const span = startObservation(name, type, attributes);
  try {
    return await context.with(trace.setSpan(context.active(), span), () => fn(span));
  } catch (error) {
    failObservation(span, errorChain(error));
    throw error;
  } finally {
    span.end();
  }
}

/** Adds input and output only to sampled traces, redacted. */
export function setBodies(
  span: Span,
  bodies: { input?: unknown; output?: unknown },
  ctx: Context = context.active(),
): void {
  if (!traceScopeOf(ctx)?.sampled) return;
  if (bodies.input !== undefined) span.setAttribute(ATTR.input, json(bodies.input));
  if (bodies.output !== undefined) span.setAttribute(ATTR.output, json(bodies.output));
}

/** Observation metadata: numbers, codes and flags only, never shopper text. */
export function setMetadata(span: Span, fields: Record<string, string | number | boolean>): void {
  for (const [key, value] of Object.entries(fields)) {
    span.setAttribute(`${ATTR.metadata}.${key}`, value);
  }
}

export function failObservation(span: Span, message: string, level: 'ERROR' | 'WARNING' = 'ERROR') {
  span.setStatus({ code: SpanStatusCode.ERROR, message });
  span.setAttributes({ [ATTR.level]: level, [ATTR.statusMessage]: message });
}

/** Records the usage and cost of one model request (non-overlapping buckets, as Langfuse wants). */
export function setGenerationUsage(
  span: Span,
  usage: { input: number; cacheRead: number; cacheWrite: number; output: number },
  costUsd: number,
): void {
  span.setAttributes({
    [ATTR.usage]: JSON.stringify({
      input: usage.input,
      cache_read_input_tokens: usage.cacheRead,
      cache_creation_input_tokens: usage.cacheWrite,
      output: usage.output,
    }),
    [ATTR.cost]: JSON.stringify({ total: Number(costUsd.toFixed(6)) }),
  });
}

function json(value: unknown): string {
  return JSON.stringify(redactDeep(value));
}
