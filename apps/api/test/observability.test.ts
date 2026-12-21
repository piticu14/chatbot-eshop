import { createFakeModel } from '@eshop-chat/agent';
import { createTestShop, type TestShop } from '@eshop-chat/db/testing';
import { ATTR } from '@eshop-chat/observability';
import { captureSpans } from '@eshop-chat/observability/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Api, logs, ORIGIN, readEvents, startApi, urls } from './harness.ts';

/** B-11: request IDs and logs, and the trace of an answer. */
const traces = captureSpans();
let api: Api;
let sampled: Api;
let shop: TestShop;

beforeAll(async () => {
  api = await startApi({ TRACE_BODY_SAMPLE_RATE: 0 });
  sampled = await startApi({ TRACE_BODY_SAMPLE_RATE: 1 });
  shop = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
});
afterAll(async () => {
  await api?.close();
  await sampled?.close();
});
beforeEach(() => {
  traces.reset();
  logs.reset();
});

const QUESTION = 'Kde je objednávka 2024001234? Můj e-mail je jana@example.cz';

async function ask(target: Api, text = QUESTION) {
  const token = await target.session(shop.siteKey);
  const response = await target.post('/v1/chat/messages', { text }, { token });
  const events = await readEvents(response);
  const conversationId = (events[0] as { messageMetadata: { conversationId: string } })
    .messageMetadata.conversationId;
  // The trace ends after the answer is stored, just before the stream closes.
  await expect.poll(() => traces.byName('chat.answer').length).toBe(1);
  return { response, conversationId, root: traces.byName('chat.answer')[0] };
}

describe('request IDs and logs', () => {
  it('returns a request ID and logs the request with it and the tenant, as JSON', async () => {
    const { response } = await ask(api);
    const id = response.headers.get('x-request-id');
    expect(id).toMatch(/^[\w-]{20,64}$/);
    const line = logs.entries.find((e) => e.msg === 'request' && e.requestId === id);
    expect(line).toMatchObject({
      level: 'info',
      method: 'POST',
      path: '/v1/chat/messages',
      status: 200,
      tenantId: shop.tenantId,
      siteId: shop.siteId,
    });
    expect(typeof line?.durationMs).toBe('number');
  });

  it('keeps a short request ID from a proxy, and replaces a long or odd one', async () => {
    const send = (id: string) =>
      fetch(`${api.base}/v1/chat/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-request-id': id },
        body: JSON.stringify({ siteKey: shop.siteKey }),
      });
    expect((await send('proxy-abc-123')).headers.get('x-request-id')).toBe('proxy-abc-123');
    expect((await send('x'.repeat(65))).headers.get('x-request-id')).not.toBe('x'.repeat(65));
    expect((await send('a b"c')).headers.get('x-request-id')).not.toBe('a b"c');
  });

  it('never writes what the shopper typed into a log line', async () => {
    await ask(sampled);
    const text = JSON.stringify(logs.entries);
    expect(text).not.toContain('2024001234');
    expect(text).not.toContain('jana@example.cz');
  });
});

describe('answer trace', () => {
  it('has the tenant, site, request, conversation and outcome, without bodies when not sampled', async () => {
    const { response, conversationId, root } = await ask(api);
    expect(root?.attributes).toMatchObject({
      [ATTR.type]: 'agent',
      [ATTR.traceName]: 'chat.answer',
      [`${ATTR.traceMetadata}.tenant_id`]: shop.tenantId,
      [`${ATTR.traceMetadata}.site_id`]: shop.siteId,
      [`${ATTR.traceMetadata}.request_id`]: response.headers.get('x-request-id'),
      [ATTR.session]: conversationId,
      [`${ATTR.metadata}.status`]: 'complete',
      [`${ATTR.metadata}.model`]: 'fake',
    });
    expect(root?.attributes[`${ATTR.metadata}.ttft_ms`]).toEqual(expect.any(Number));
    expect(root?.attributes[`${ATTR.metadata}.latency_ms`]).toEqual(expect.any(Number));
    expect(root?.attributes[ATTR.input]).toBeUndefined();
    expect(root?.attributes[ATTR.output]).toBeUndefined();
    // No visitor or customer ID anywhere in the trace (data-protection.md §6.6).
    expect(JSON.stringify(traces.spans().map((s) => s.attributes))).not.toMatch(/vis_|visitor/);
  });

  it('carries the redacted question and answer in a sampled trace', async () => {
    const { root } = await ask(sampled);
    const input = String(root?.attributes[ATTR.input]);
    expect(input).toContain('[number]');
    expect(input).toContain('[email]');
    expect(input).not.toContain('2024001234');
    expect(input).not.toContain('jana@example.cz');
    expect(String(root?.attributes[ATTR.output]).length).toBeGreaterThan(2);
  });

  it('marks a failed answer as an error', async () => {
    api.useModel({
      name: 'broken',
      // biome-ignore lint/correctness/useYield: it fails before the first part
      async *stream() {
        throw new Error('provider detail');
      },
    });
    try {
      const { root } = await ask(api, 'Ahoj');
      expect(root?.attributes[ATTR.level]).toBe('ERROR');
      expect(root?.attributes[`${ATTR.metadata}.error_code`]).toBe('model_error');
    } finally {
      api.useModel(createFakeModel({ delayMs: 1 }));
    }
  });

  it('ends the trace with a warning when the answer is refused before it starts', async () => {
    const broke = await createTestShop(urls.owner, {
      allowedOrigins: [ORIGIN],
      monthlyBudgetUsd: 0.01,
    });
    const token = await api.session(broke.siteKey);
    const response = await api.post('/v1/chat/messages', { text: 'Ahoj' }, { token });
    expect(response.status).toBe(503);
    const [root] = traces.byName('chat.answer');
    expect(root?.attributes[ATTR.level]).toBe('WARNING');
    expect(root?.attributes[ATTR.statusMessage]).toBe('budget_exhausted');
  });

  it('leaves no trace for a rate-limited request', async () => {
    const limited = await startApi({ RATE_LIMIT_MESSAGES_PER_VISITOR: 1 });
    try {
      const token = await limited.session(shop.siteKey);
      await readEvents(await limited.post('/v1/chat/messages', { text: 'Ahoj' }, { token }));
      await expect.poll(() => traces.byName('chat.answer').length).toBe(1);
      const refused = await limited.post('/v1/chat/messages', { text: 'Ahoj' }, { token });
      expect(refused.status).toBe(429);
      expect(traces.byName('chat.answer')).toHaveLength(1);
    } finally {
      await limited.close();
    }
  });
});
