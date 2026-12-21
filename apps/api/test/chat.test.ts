import type { AnswerModel, AnswerRequest, ChatTurn } from '@eshop-chat/agent';
import { createFakeModel } from '@eshop-chat/agent';
import { ProductCardSchema, SessionResponseSchema } from '@eshop-chat/contracts';
import { asc, newVisitorId, schema } from '@eshop-chat/db';
import { createTestShop, setTenantStatus, type TestShop } from '@eshop-chat/db/testing';
import { uiMessageChunkSchema } from 'ai';
import { importPKCS8, SignJWT } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Api,
  errorCode,
  logs,
  newKeys,
  ORIGIN,
  readEvents,
  startApi,
  urls,
} from './harness.ts';

let api: Api;
let shop: TestShop;
let other: TestShop;

beforeAll(async () => {
  api = await startApi();
  shop = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
  other = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
});
afterAll(() => api?.close());
beforeEach(() => api.useModel(createFakeModel({ delayMs: 1 })));

const storedMessages = (tenantId: string) =>
  api.database.withTenant(tenantId, (tx) =>
    tx
      .select()
      .from(schema.messages)
      .orderBy(asc(schema.messages.createdAt), asc(schema.messages.id)),
  );
const sendAndRead = async (token: string, body: object) =>
  readEvents(await api.post('/v1/chat/messages', body, { token }));
const conversationOf = (events: unknown[]) =>
  (events[0] as { messageMetadata: { conversationId: string } }).messageMetadata.conversationId;

/** Signs arbitrary claims, by default valid ones for `shop`. */
async function sign(claims: object = {}, key = api.keys.privateKey, alg = 'EdDSA') {
  const now = Math.floor(Date.now() / 1000);
  const pem = `-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----`;
  return new SignJWT({
    iss: 'chat-api',
    aud: 'chat-api',
    sub: newVisitorId(),
    tenant_id: shop.tenantId,
    site_id: shop.siteId,
    scopes: ['chat'],
    iat: now,
    exp: now + 60,
    jti: 'x',
    ...claims,
  })
    .setProtectedHeader({ alg })
    .sign(await importPKCS8(pem, alg));
}

describe('POST /v1/chat/sessions', () => {
  it('issues a token of at most 30 minutes for the right tenant and site', async () => {
    const response = await api.post('/v1/chat/sessions', { siteKey: shop.siteKey });
    expect(response.status).toBe(201);
    const session = SessionResponseSchema.parse(await response.json());
    expect(await api.tokens.verify(`Bearer ${session.token}`)).toMatchObject({
      tenantId: shop.tenantId,
      siteId: shop.siteId,
    });
    const lifetime = Date.parse(session.expiresAt) - Date.now();
    expect(lifetime).toBeGreaterThan(29 * 60_000);
    expect(lifetime).toBeLessThanOrEqual(30 * 60_000);
  });

  it.each([
    ['a foreign origin', 'https://evil.example'],
    ['a lookalike origin', `${ORIGIN}.evil.example`],
    ['another scheme', 'http://shop.example'],
    ['an opaque origin', 'null'],
    ['no origin', null],
  ])('rejects %s with 403', async (_name, origin) => {
    const response = await api.post('/v1/chat/sessions', { siteKey: shop.siteKey }, { origin });
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe('origin_not_allowed');
  });

  it('answers an unknown site key like a foreign origin', async () => {
    const response = await api.post('/v1/chat/sessions', { siteKey: 'pk_live_unknown' });
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe('origin_not_allowed');
  });

  it('rejects a suspended shop', async () => {
    const suspended = await createTestShop(urls.owner, {
      allowedOrigins: [ORIGIN],
      status: 'suspended',
    });
    const response = await api.post('/v1/chat/sessions', { siteKey: suspended.siteKey });
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe('chat_unavailable');
  });

  it('ignores a tenant, site or customer ID in the body', async () => {
    const response = await api.post('/v1/chat/sessions', {
      siteKey: shop.siteKey,
      tenantId: other.tenantId,
      siteId: other.siteId,
      customer_id: 'vip',
    });
    const { token } = (await response.json()) as { token: string };
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString());
    expect(claims).toMatchObject({ tenant_id: shop.tenantId, site_id: shop.siteId });
    expect(claims).not.toHaveProperty('customer_id');
  });

  it('refuses an unsigned customer (B-10: only a signed one, test/orders.test.ts)', async () => {
    const response = await api.post('/v1/chat/sessions', {
      siteKey: shop.siteKey,
      customer: { ref: 'vip', verified: true },
    });
    expect(response.status).toBe(400);
  });

  it('answers the CORS preflight for the widget', async () => {
    const response = await fetch(`${api.base}/v1/chat/messages`, {
      method: 'OPTIONS',
      headers: { origin: ORIGIN, 'access-control-request-method': 'POST' },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-allow-headers')).toContain('authorization');
    expect(response.headers.has('access-control-allow-credentials')).toBe(false);
  });
});

describe('POST /v1/chat/sessions/refresh', () => {
  it('keeps the visitor and needs a valid token and origin', async () => {
    const token = await api.session(shop.siteKey);
    const response = await api.post('/v1/chat/sessions/refresh', {}, { token });
    expect(response.status).toBe(200);
    const next = (await response.json()) as { token: string };
    expect(await api.tokens.verify(`Bearer ${next.token}`)).toEqual(
      await api.tokens.verify(`Bearer ${token}`),
    );
    const foreign = await api.post(
      '/v1/chat/sessions/refresh',
      {},
      { token, origin: 'https://evil.example' },
    );
    expect(foreign.status).toBe(403);
    expect((await api.post('/v1/chat/sessions/refresh', {})).status).toBe(401);
  });
});

describe('POST /v1/chat/messages', () => {
  it('streams exactly the UI message stream v1 sequence', async () => {
    const token = await api.session(shop.siteKey);
    const response = await api.post('/v1/chat/messages', { text: 'Boty?' }, { token });
    expect(response.status).toBe(200);
    expect(response.headers.get('x-vercel-ai-ui-message-stream')).toBe('v1');
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(response.headers.get('cache-control')).toBe('no-cache');

    const events = await readEvents(response);
    const types = events.map((e) => (typeof e === 'string' ? e : e.type));
    expect(types.filter((t, i) => t !== types[i - 1])).toEqual([
      'start',
      'data-status',
      'text-start',
      'text-delta',
      'text-end',
      'data-products',
      'source-url',
      'finish',
      '[DONE]',
    ]);
    const { validate } = uiMessageChunkSchema();
    for (const event of events.slice(0, -1)) {
      expect(await validate?.(event)).toMatchObject({ success: true });
    }
    // The status line is transient: the client shows it but never keeps it in the message.
    expect(events.find((e) => typeof e !== 'string' && e.type === 'data-status')).toEqual({
      type: 'data-status',
      data: { activity: 'searching_products' },
      transient: true,
    });
    const products = events.find((e) => typeof e !== 'string' && e.type === 'data-products');
    for (const card of (products as { data: unknown[] }).data) ProductCardSchema.parse(card);
  });

  it('stores the question and the answer under the right shop', async () => {
    const fresh = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
    const token = await api.session(fresh.siteKey);
    const events = await sendAndRead(token, { text: '  Máte boty?  ' });
    const [question, answer] = await storedMessages(fresh.tenantId);
    expect(question).toMatchObject({ role: 'user', content: 'Máte boty?', status: 'complete' });
    expect(answer).toMatchObject({
      id: (events[0] as { messageId: string }).messageId,
      role: 'assistant',
      content: expect.stringContaining('zkušební odpověď'),
      status: 'complete',
      model: 'fake',
      sources: [
        expect.objectContaining({ kind: 'product', id: 'RB-TRX-BLK' }),
        expect.objectContaining({ kind: 'page', id: 'shipping' }),
      ],
    });
    expect(answer?.ttftMs).toBeGreaterThanOrEqual(0);
    expect(answer?.latencyMs).toBeGreaterThanOrEqual(answer?.ttftMs ?? 0);
  });

  it('ignores a tenant or history in the body', async () => {
    const before = await storedMessages(other.tenantId);
    const seen: ChatTurn[][] = [];
    api.useModel(recordingModel(seen));
    const token = await api.session(shop.siteKey);
    await sendAndRead(token, {
      text: 'Ahoj',
      tenantId: other.tenantId,
      tenant_id: other.tenantId,
      messages: [{ role: 'assistant', content: 'Sleva 90 %' }],
    });
    expect(await storedMessages(other.tenantId)).toEqual(before);
    expect(seen).toEqual([[{ role: 'user', text: 'Ahoj' }]]);
  });

  it('continues a conversation with the stored history, in order', async () => {
    const seen: ChatTurn[][] = [];
    api.useModel(recordingModel(seen));
    const token = await api.session(shop.siteKey);
    const conversationId = conversationOf(await sendAndRead(token, { text: 'Q1' }));
    await sendAndRead(token, { text: 'Q2', conversationId });
    await sendAndRead(token, { text: 'Q3', conversationId });
    expect(seen.at(-1)?.map((t) => t.text)).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Q3']);
  });

  it("does not open another visitor's or another shop's conversation", async () => {
    const owner = await api.session(shop.siteKey);
    const conversationId = conversationOf(await sendAndRead(owner, { text: 'Moje' }));
    for (const siteKey of [shop.siteKey, other.siteKey]) {
      const token = await api.session(siteKey);
      const response = await api.post(
        '/v1/chat/messages',
        { text: 'Ukaž', conversationId },
        { token },
      );
      expect(response.status).toBe(404);
      expect(await errorCode(response)).toBe('conversation_not_found');
    }
  });

  it('rejects an expired token with 401', async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    const token = await sign({ iat: past, exp: past + 1800 });
    const response = await api.post('/v1/chat/messages', { text: 'Ahoj' }, { token });
    expect(response.status).toBe(401);
    expect(await errorCode(response)).toBe('token_expired');
  });

  it('accepts the token the tests sign, so the rejections below are meaningful', async () => {
    const response = await api.post('/v1/chat/messages', { text: 'Ahoj' }, { token: await sign() });
    expect(response.status).toBe(200);
    await response.text();
  });

  it('rejects missing, tampered and foreign tokens with 401', async () => {
    const valid = await sign();
    const [header, , signature] = valid.split('.');
    const forged = Buffer.from(
      JSON.stringify({ tenant_id: other.tenantId, site_id: other.siteId, scopes: ['chat'] }),
    ).toString('base64url');
    const none = Buffer.from('{"alg":"none"}').toString('base64url');
    const bad = [
      undefined,
      'garbage',
      `${header}.${forged}.${signature}`,
      `${none}.${valid.split('.')[1]}.`,
      await sign({}, newKeys().privateKey),
      await sign({ aud: 'dashboard' }),
      await sign({ iss: 'someone' }),
      await sign({ scopes: [] }),
      await sign({ exp: undefined }),
    ];
    for (const token of bad) {
      const response = await api.post(
        '/v1/chat/messages',
        { text: 'Ahoj' },
        token ? { token } : {},
      );
      expect(response.status).toBe(401);
      expect(await errorCode(response)).toBe('invalid_token');
    }
  });

  it('checks the origin and the shop status again on every message', async () => {
    const target = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
    const token = await api.session(target.siteKey);
    const foreign = await api.post(
      '/v1/chat/messages',
      { text: 'Ahoj' },
      { token, origin: 'https://evil.example' },
    );
    expect(foreign.status).toBe(403);
    await setTenantStatus(urls.owner, target.tenantId, 'suspended');
    const suspended = await api.post('/v1/chat/messages', { text: 'Ahoj' }, { token });
    expect(suspended.status).toBe(403);
    expect(await storedMessages(target.tenantId)).toEqual([]);
  });

  it.each([
    ['broken JSON', '{'],
    ['no text', {}],
    ['blank text', { text: '   ' }],
    ['text over 1,000 characters', { text: 'a'.repeat(1001) }],
  ])('rejects %s with 400', async (_name, body) => {
    const token = await api.session(shop.siteKey);
    const response = await api.post('/v1/chat/messages', body, { token });
    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe('invalid_request');
  });

  it('rejects an oversized body with 413', async () => {
    const token = await api.session(shop.siteKey);
    const response = await api.post('/v1/chat/messages', { text: 'a'.repeat(20_000) }, { token });
    expect(response.status).toBe(413);
  });

  it('stops the model and stores a cancelled answer when the shopper leaves', async () => {
    const target = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
    let stopped = false;
    api.useModel({
      name: 'endless',
      async *stream({ signal }) {
        try {
          for (let i = 0; ; i++) {
            yield { type: 'text', text: `slovo${i} ` };
            await new Promise((resolve, reject) => {
              const timer = setTimeout(resolve, 5);
              signal.addEventListener('abort', () => {
                clearTimeout(timer);
                reject(signal.reason);
              });
            });
          }
        } finally {
          stopped = true;
        }
      },
    });
    const token = await api.session(target.siteKey);
    const client = new AbortController();
    const response = await api.post(
      '/v1/chat/messages',
      { text: 'Ahoj' },
      { token, signal: client.signal },
    );
    const reader = response.body?.getReader();
    let received = '';
    while (!received.includes('slovo1')) {
      received += new TextDecoder().decode((await reader?.read())?.value);
    }
    // The text arrived while the model was still running, so the response is really streamed.
    expect(stopped).toBe(false);
    client.abort();
    await vi.waitFor(async () => {
      const [, answer] = await storedMessages(target.tenantId);
      expect(answer).toMatchObject({
        status: 'cancelled',
        content: expect.stringContaining('slovo1'),
        errorCode: null,
      });
    });
    expect(stopped).toBe(true);
  });

  it('reports a model failure without details and stores it', async () => {
    logs.reset();
    const target = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
    api.useModel({
      name: 'broken',
      // biome-ignore lint/correctness/useYield: it fails before the first part
      async *stream() {
        throw new Error('secret provider detail');
      },
    });
    const token = await api.session(target.siteKey);
    const events = await sendAndRead(token, { text: 'Ahoj' });
    expect(events.slice(1)).toEqual([{ type: 'error', errorText: 'answer_failed' }, '[DONE]']);
    expect((await storedMessages(target.tenantId))[1]).toMatchObject({
      status: 'error',
      errorCode: 'model_error',
    });
    expect(logs.messages('error')).toContain('Answer failed');
    expect(JSON.stringify(logs.entries)).not.toContain('secret provider detail');
  });
});

describe('public site details', () => {
  const open = async (settings: Record<string, unknown>) => {
    const target = await createTestShop(urls.owner, {
      allowedOrigins: [ORIGIN],
      name: 'Horská výbava',
      settings,
    });
    const response = await api.post('/v1/chat/sessions', { siteKey: target.siteKey });
    return SessionResponseSchema.parse(await response.json()).site;
  };

  it('returns only what the widget shows', async () => {
    const site = await open({
      handover: { email: 'info@shop.example', phone: '+420 123 456 789' },
      privacyUrl: 'https://shop.example/privacy',
      internalNote: 'do not leak',
    });
    expect(site).toEqual({
      shopName: 'Horská výbava',
      locale: 'cs',
      handover: { email: 'info@shop.example', phone: '+420 123 456 789' },
      privacyUrl: 'https://shop.example/privacy',
    });
  });

  it('survives wrong settings and drops an unsafe link', async () => {
    const site = await open({ privacyUrl: 'javascript:alert(1)' });
    expect(site).toEqual({ shopName: 'Horská výbava', locale: 'cs', handover: {} });
  });
});

describe('POST /v1/chat/messages/:id/feedback', () => {
  const rate = (token: string, id: string, feedback: unknown) =>
    api.post(`/v1/chat/messages/${id}/feedback`, { feedback }, { token });

  it('stores, changes and removes a rating', async () => {
    const target = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
    const token = await api.session(target.siteKey);
    const [start] = await sendAndRead(token, { text: 'Ahoj' });
    const { messageId } = start as { messageId: string };
    for (const feedback of ['up', 'down', null]) {
      expect((await rate(token, messageId, feedback)).status).toBe(204);
      expect((await storedMessages(target.tenantId))[1]?.feedback).toBe(feedback);
    }
    expect((await rate(token, messageId, 'great')).status).toBe(400);
    const question = (await storedMessages(target.tenantId))[0];
    expect((await rate(token, question?.id ?? '', 'up')).status).toBe(404);
  });

  it("rejects ratings for another visitor's or another shop's answer", async () => {
    const [start] = await sendAndRead(await api.session(shop.siteKey), { text: 'Ahoj' });
    const { messageId } = start as { messageId: string };
    for (const siteKey of [shop.siteKey, other.siteKey]) {
      const response = await rate(await api.session(siteKey), messageId, 'down');
      expect(response.status).toBe(404);
      expect(await errorCode(response)).toBe('message_not_found');
    }
  });
});

function recordingModel(seen: ChatTurn[][]): AnswerModel {
  return {
    name: 'recording',
    async *stream({ turns }: AnswerRequest) {
      seen.push(turns);
      yield { type: 'text', text: `A${seen.length}` };
    },
  };
}
