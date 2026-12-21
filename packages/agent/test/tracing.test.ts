import { ATTR, startTrace, withTraceContext } from '@eshop-chat/observability';
import { captureLogs, captureSpans } from '@eshop-chat/observability/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnswerPart } from '../src/answer.ts';
import { createClaudeModel } from '../src/claude-model.ts';
import { fakeTools, type ScriptedReply, scriptedClient } from '../src/testing.ts';

/** B-11: what one answer leaves in the trace. */
const traces = captureSpans();
captureLogs();
beforeEach(() => traces.reset());

async function answer(replies: ScriptedReply[], sampled = false, question = 'Máte běžecké boty?') {
  const { client } = scriptedClient(replies);
  const model = createClaudeModel({
    client,
    models: { fast: 'claude-haiku-5-5', strong: 'claude-sonnet-5-5' },
    effort: 'low',
    inferenceGeo: 'global',
  });
  const root = startTrace('chat.answer', { tenantId: 'ten_a', siteId: 'site_a', sampled });
  const parts: AnswerPart[] = [];
  await withTraceContext(root.context, async () => {
    for await (const part of model.stream({
      turns: [{ role: 'user', text: question }],
      signal: new AbortController().signal,
      context: {
        shop: {
          name: 'Demo',
          url: 'https://shop.example/',
          locale: 'cs',
          contact: { email: 'a@shop.example' },
        },
        shopperTurns: 1,
        tools: fakeTools(),
      },
    })) {
      parts.push(part);
    }
  });
  root.span.end();
  return parts;
}

describe('answer trace', () => {
  it('has one generation per model request and one span per tool call, in the same trace', async () => {
    await answer([
      {
        tools: [{ name: 'search_products', input: { query: 'běžecké boty' } }],
        usage: { input_tokens: 1200, cache_read_input_tokens: 3000, output_tokens: 40 },
      },
      { text: 'Máme Trail X.', usage: { input_tokens: 300, cache_read_input_tokens: 4200 } },
    ]);
    const generations = traces.byName('claude.messages');
    expect(generations).toHaveLength(2);
    const [tool] = traces.byName('tool.search_products');
    expect(tool?.attributes[ATTR.type]).toBe('tool');
    const root = traces.byName('chat.answer')[0];
    const traceIds = new Set(traces.spans().map((s) => s.spanContext().traceId));
    expect(traceIds).toEqual(new Set([root?.spanContext().traceId]));
    for (const g of generations)
      expect(g.parentSpanContext?.spanId).toBe(root?.spanContext().spanId);
    expect(tool?.parentSpanContext?.spanId).toBe(root?.spanContext().spanId);
  });

  it('records model, usage in separate buckets, cost and the first token on each generation', async () => {
    await answer([
      { text: 'Máme Trail X.', usage: { input_tokens: 300, cache_read_input_tokens: 4200 } },
    ]);
    const [g] = traces.byName('claude.messages');
    expect(g?.attributes[ATTR.type]).toBe('generation');
    expect(g?.attributes[ATTR.model]).toBe('claude-haiku-5-5');
    expect(JSON.parse(String(g?.attributes[ATTR.usage]))).toEqual({
      input: 300,
      cache_read_input_tokens: 4200,
      cache_creation_input_tokens: 0,
      output: 100,
    });
    expect(JSON.parse(String(g?.attributes[ATTR.cost])).total).toBeGreaterThan(0);
    expect(Date.parse(String(g?.attributes[ATTR.completionStart]))).not.toBeNaN();
    expect(g?.attributes[`${ATTR.metadata}.stop_reason`]).toBe('end_turn');
    expect(g?.attributes[`${ATTR.traceMetadata}.tenant_id`]).toBe('ten_a');
  });

  it('never puts prompts, answers or tool results on a generation', async () => {
    await answer([{ text: 'Odpověď pro jana@example.cz' }], true);
    for (const span of traces.byName('claude.messages')) {
      expect(span.attributes[ATTR.input]).toBeUndefined();
      expect(span.attributes[ATTR.output]).toBeUndefined();
    }
  });

  it('adds redacted tool arguments only to sampled traces', async () => {
    const replies: ScriptedReply[] = [
      { tools: [{ name: 'search_products', input: { query: 'boty pro jana@example.cz' } }] },
      { text: 'Hotovo.' },
    ];
    await answer(replies, false);
    expect(traces.byName('tool.search_products')[0]?.attributes[ATTR.input]).toBeUndefined();
    traces.reset();
    await answer(replies, true);
    const input = String(traces.byName('tool.search_products')[0]?.attributes[ATTR.input]);
    expect(input).toContain('[email]');
    expect(input).not.toContain('jana@');
  });

  it('marks a refusal as a warning', async () => {
    await answer([
      { text: '', stop: 'refusal' },
      { text: '', stop: 'refusal' },
    ]);
    const levels = traces.byName('claude.messages').map((s) => s.attributes[ATTR.level]);
    expect(levels).toContain('WARNING');
  });
});
