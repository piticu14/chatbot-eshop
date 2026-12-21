import { context, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ATTR,
  failObservation,
  inObservation,
  sampleBodies,
  setBodies,
  setGenerationUsage,
  startObservation,
  startTrace,
  type TraceScope,
} from '../src/index.ts';
import { createLangfuseProcessor, ownSpansOnly, startTracing } from '../src/setup.ts';

const memory = new InMemorySpanExporter();
// What Langfuse would receive: its own processor, our filter and mask, an in-memory exporter.
const langfuse = new InMemorySpanExporter();
const langfuseProcessor = createLangfuseProcessor({
  publicKey: 'pk-lf-test',
  secretKey: 'sk-lf-test',
  baseUrl: 'http://127.0.0.1:9',
  exporter: langfuse,
});
startTracing([new SimpleSpanProcessor(memory), langfuseProcessor]);
afterEach(async () => {
  await langfuseProcessor.forceFlush();
  memory.reset();
  langfuse.reset();
});

const scope = (sampled: boolean): TraceScope => ({
  tenantId: 'ten_a',
  siteId: 'site_a',
  requestId: 'req-1',
  sampled,
});

async function answer(sampled: boolean) {
  const root = startTrace('chat.answer', scope(sampled));
  await context.with(root.context, async () => {
    setBodies(root.span, { input: 'Mám objednávku 2024001234, jana@example.cz' });
    await inObservation('search', 'retriever', async (span) => {
      setBodies(span, { input: { query: 'boty' }, output: ['RB-TRXW'] });
    });
    const generation = startObservation('claude.messages', 'generation', {
      [ATTR.model]: 'claude-haiku-5-5',
    });
    setGenerationUsage(
      generation,
      { input: 10, cacheRead: 900, cacheWrite: 0, output: 50 },
      0.0012,
    );
    generation.end();
  });
  root.span.end();
}

describe('traces', () => {
  it('puts the tenant, site and request on every span of the trace', async () => {
    await answer(false);
    const spans = memory.getFinishedSpans();
    expect(spans.map((s) => s.name).sort()).toEqual(['chat.answer', 'claude.messages', 'search']);
    for (const span of spans) {
      expect(span.attributes[`${ATTR.traceMetadata}.tenant_id`]).toBe('ten_a');
      expect(span.attributes[`${ATTR.traceMetadata}.site_id`]).toBe('site_a');
      expect(span.attributes[`${ATTR.traceMetadata}.request_id`]).toBe('req-1');
      expect(span.attributes[ATTR.tags]).toEqual(['tenant:ten_a']);
    }
    const ids = new Set(spans.map((s) => s.spanContext().traceId));
    expect(ids.size).toBe(1);
  });

  it('adds a conversation set after the start to the spans that start later', async () => {
    const s = scope(false);
    const root = startTrace('chat.answer', s);
    s.sessionId = 'conv_1';
    context.with(root.context, () => startObservation('later', 'span').end());
    root.span.end();
    const byName = Object.fromEntries(memory.getFinishedSpans().map((x) => [x.name, x]));
    expect(byName.later?.attributes[ATTR.session]).toBe('conv_1');
    expect(byName['chat.answer']?.attributes[ATTR.session]).toBeUndefined();
  });

  it('records bodies only in sampled traces, and redacted', async () => {
    await answer(false);
    for (const span of memory.getFinishedSpans()) {
      expect(span.attributes[ATTR.input]).toBeUndefined();
      expect(span.attributes[ATTR.output]).toBeUndefined();
    }
    memory.reset();
    await answer(true);
    const root = memory.getFinishedSpans().find((s) => s.name === 'chat.answer');
    const input = String(root?.attributes[ATTR.input]);
    expect(input).toContain('[number]');
    expect(input).toContain('[email]');
    expect(input).not.toContain('2024001234');
    expect(input).not.toContain('jana@');
  });

  it('always records model, usage and cost, in buckets that do not overlap', async () => {
    await answer(false);
    const generation = memory.getFinishedSpans().find((s) => s.name === 'claude.messages');
    expect(generation?.attributes[ATTR.type]).toBe('generation');
    expect(generation?.attributes[ATTR.model]).toBe('claude-haiku-5-5');
    expect(JSON.parse(String(generation?.attributes[ATTR.usage]))).toEqual({
      input: 10,
      cache_read_input_tokens: 900,
      cache_creation_input_tokens: 0,
      output: 50,
    });
    expect(JSON.parse(String(generation?.attributes[ATTR.cost]))).toEqual({ total: 0.0012 });
  });

  it('marks a failed observation as an error and still ends it', async () => {
    await expect(
      inObservation('tool', 'tool', async () => {
        throw new Error('lookup failed for jana@example.cz');
      }),
    ).rejects.toThrow();
    const [span] = memory.getFinishedSpans();
    expect(span?.attributes[ATTR.level]).toBe('ERROR');
    expect(span?.attributes[ATTR.statusMessage]).toBe('Error');
    const warn = startObservation('budget', 'span');
    failObservation(warn, 'budget_exhausted', 'WARNING');
    warn.end();
    expect(memory.getFinishedSpans()[1]?.attributes[ATTR.level]).toBe('WARNING');
  });

  it('sends only our own spans to Langfuse', async () => {
    await answer(false);
    trace.getTracer('some-library').startSpan('foreign').end();
    await langfuseProcessor.forceFlush();
    const exported = langfuse.getFinishedSpans().map((s) => s.name);
    expect(exported.sort()).toEqual(['chat.answer', 'claude.messages', 'search']);
    expect(memory.getFinishedSpans().map((s) => s.name)).toContain('foreign');
    expect(
      ownSpansOnly({
        otelSpan: memory.getFinishedSpans().find((s) => s.name === 'foreign') as never,
      }),
    ).toBe(false);
  });
});

describe('sampleBodies', () => {
  it('keeps a share of traces', () => {
    expect(sampleBodies(0)).toBe(false);
    expect(sampleBodies(1)).toBe(true);
    expect(sampleBodies(0.1, () => 0.05)).toBe(true);
    expect(sampleBodies(0.1, () => 0.5)).toBe(false);
  });
});
