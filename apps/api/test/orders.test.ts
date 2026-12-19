import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createClaudeModel } from '@eshop-chat/agent';
import { scriptedClient } from '@eshop-chat/agent/testing';
import {
  createOrderLookup,
  createSafeFetch,
  newSiteSecret,
  signCustomer,
  verifyWebhook,
} from '@eshop-chat/connectors';
import { createSecretBox, eq, schema } from '@eshop-chat/db';
import { createTestShop, type TestShop } from '@eshop-chat/db/testing';
import type { SearchIndex } from '@eshop-chat/retrieval';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Api, errorCode, ORIGIN, readEvents, startApi, urls } from './harness.ts';

/**
 * B-10 "Done when": no order data without verification, a forged signature is rejected, and every
 * lookup is in `tool_calls`. Real Postgres and Redis, a real HTTP webhook (the shop), a scripted
 * Claude (no paid calls).
 */

const secrets = createSecretBox(randomBytes(32).toString('base64'));
const secret = newSiteSecret();
const otherSecret = newSiteSecret();

const ORDERS = [
  {
    customerId: 'cust-1001',
    email: 'jana.novakova@example.com',
    order: { number: '2026001234', status: 'shipped', carrier: 'PPL' },
  },
  {
    customerId: 'cust-1002',
    email: 'petr.svoboda@example.com',
    order: { number: '2026001250', status: 'processing' },
  },
];

/** The shop's webhook: checks our signature, then answers only for a matching proof. */
const webhookCalls: { body: Record<string, unknown>; signed: boolean }[] = [];
let answerWith: ((body: Record<string, unknown>) => unknown) | undefined;
const shopServer = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => {
    raw += c;
  });
  req.on('end', () => {
    const signed = verifyWebhook(
      secret,
      req.headers['x-eshopchat-signature'] as string,
      raw,
      Math.floor(Date.now() / 1000),
    );
    const body = JSON.parse(raw) as Record<string, unknown>;
    webhookCalls.push({ body, signed });
    const match = ORDERS.find(
      (o) =>
        o.order.number === body.orderNumber &&
        (o.email === body.email || o.customerId === body.customerId),
    );
    res.writeHead(signed ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answerWith ? answerWith(body) : { order: match?.order ?? null }));
  });
});

const emptyIndex = { collection: 'fake', search: async () => [] } as unknown as SearchIndex;

let api: Api;
let shop: TestShop;
let noOrders: TestShop;
let other: TestShop;

async function configure(
  owner: TestShop,
  options: { secret?: string; orders?: boolean; url?: string },
) {
  await api.database.withTenant(owner.tenantId, (tx) =>
    tx
      .update(schema.sites)
      .set({
        capabilities: options.orders ? ['products', 'pages', 'orders'] : ['products', 'pages'],
        settings: {
          handover: { email: 'info@shop.example' },
          ...(options.url ? { orderLookupUrl: options.url } : {}),
        },
        siteSecretEncrypted: options.secret ? secrets.encrypt(options.secret, owner.siteId) : null,
      })
      .where(eq(schema.sites.id, owner.siteId)),
  );
}

beforeAll(async () => {
  await new Promise<void>((r) => shopServer.listen(0, '127.0.0.1', r));
  const host = `127.0.0.1:${(shopServer.address() as AddressInfo).port}`;
  api = await startApi(
    { RATE_LIMIT_ORDER_LOOKUPS_PER_VISITOR_HOUR: 3 },
    {
      searchIndex: emptyIndex,
      orders: {
        secrets,
        lookup: createOrderLookup({ fetch: createSafeFetch({ allowPrivateHosts: [host] }) }),
      },
    },
  );
  shop = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
  noOrders = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
  other = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
  const url = `http://${host}/order-lookup`;
  await configure(shop, { secret, orders: true, url });
  await configure(noOrders, { secret });
  await configure(other, { secret: otherSecret, orders: true, url });
});
afterAll(async () => {
  await api?.close();
  shopServer.close();
});
beforeEach(() => {
  webhookCalls.length = 0;
  answerWith = undefined;
});

const now = () => Math.floor(Date.now() / 1000);
const customer = (id: string, key = secret, issuedAt = now()) => ({
  id,
  issuedAt,
  signature: signCustomer(key, id, issuedAt),
});

async function session(siteKey: string, body: Record<string, unknown> = {}) {
  return api.post('/v1/chat/sessions', { siteKey, ...body });
}
async function token(siteKey: string, body: Record<string, unknown> = {}) {
  const response = await session(siteKey, body);
  expect(response.status).toBe(201);
  return ((await response.json()) as { token: string }).token;
}

/** One question; the scripted model calls get_order_status with `input`, then answers. */
async function askOrder(visitorToken: string, input: Record<string, unknown>) {
  const { client, requests } = scriptedClient([
    { tools: [{ name: 'get_order_status', input }] },
    { text: 'Hotovo.' },
  ]);
  api.useModel(
    createClaudeModel({
      client,
      models: { fast: 'claude-haiku-5-5', strong: 'claude-sonnet-5-5' },
      effort: 'low',
      inferenceGeo: 'global',
    }),
  );
  const events = await readEvents(
    await api.post(
      '/v1/chat/messages',
      { text: 'Kde je moje objednávka?' },
      { token: visitorToken },
    ),
  );
  const conversationId = (events[0] as { messageMetadata: { conversationId: string } })
    .messageMetadata.conversationId;
  // Only the tool results the model got back (not the question or the language reminder).
  const toolResult = JSON.stringify(
    (requests[1]?.messages ?? []).flatMap((m) =>
      Array.isArray(m.content)
        ? m.content.flatMap((b) => (b.type === 'tool_result' ? [b.content] : []))
        : [],
    ),
  );
  return { events, requests, toolResult, conversationId };
}

async function storedCalls(owner: TestShop, conversationId: string) {
  return api.database.withTenant(owner.tenantId, async (tx) => {
    const ids = (
      await tx
        .select({ id: schema.messages.id })
        .from(schema.messages)
        .where(eq(schema.messages.conversationId, conversationId))
    ).map((m) => m.id);
    const calls = await tx.select().from(schema.toolCalls);
    return calls.filter((c) => ids.includes(c.messageId) && !c.tool.startsWith('prefetch:'));
  });
}

describe('customer sign-in', () => {
  it('puts a correctly signed customer in the visitor token, hashed in the conversation', async () => {
    const visitorToken = await token(shop.siteKey, { customer: customer('cust-1001') });
    expect(await api.tokens.verify(`Bearer ${visitorToken}`)).toMatchObject({
      customerId: 'cust-1001',
      siteId: shop.siteId,
    });
    const { conversationId } = await askOrder(visitorToken, { orderNumber: '2026001234' });
    const [row] = await api.database.withTenant(shop.tenantId, (tx) =>
      tx
        .select({ ref: schema.conversations.customerRef })
        .from(schema.conversations)
        .where(eq(schema.conversations.id, conversationId)),
    );
    expect(row?.ref).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.ref).not.toContain('cust-1001');
  });

  it.each([
    ['signed with another secret', () => customer('cust-1001', otherSecret)],
    ['another customer’s signature', () => ({ ...customer('cust-1001'), id: 'cust-1002' })],
    ['older than 24 hours', () => customer('cust-1001', secret, now() - 24 * 3600 - 60)],
    ['dated in the future', () => customer('cust-1001', secret, now() + 3600)],
    ['a garbage signature', () => ({ ...customer('cust-1001'), signature: 'f'.repeat(64) })],
  ])('rejects a customer %s (403 customer_not_verified)', async (_name, make) => {
    const response = await session(shop.siteKey, { customer: make() });
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe('customer_not_verified');
  });

  it('rejects any customer for a site without a secret, and another shop’s secret', async () => {
    const plain = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
    const response = await session(plain.siteKey, { customer: customer('cust-1001') });
    expect(response.status).toBe(403);
    // Signed for `shop`, sent to `other`: other's secret does not match.
    const cross = await session(other.siteKey, { customer: customer('cust-1001') });
    expect(cross.status).toBe(403);
  });

  it('never reads a customer from unsigned body fields', async () => {
    const visitorToken = await token(shop.siteKey, {
      customerId: 'cust-1001',
      customer_id: 'cust-1001',
    });
    const visitor = await api.tokens.verify(`Bearer ${visitorToken}`);
    expect(visitor.customerId).toBeUndefined();
  });

  it('keeps the customer when the token is refreshed', async () => {
    const visitorToken = await token(shop.siteKey, { customer: customer('cust-1001') });
    const refreshed = await api.post('/v1/chat/sessions/refresh', {}, { token: visitorToken });
    const { token: next } = (await refreshed.json()) as { token: string };
    expect((await api.tokens.verify(`Bearer ${next}`)).customerId).toBe('cust-1001');
  });
});

describe('get_order_status', () => {
  it('an order number alone: nothing is looked up, nothing revealed', async () => {
    const visitorToken = await token(shop.siteKey);
    const { toolResult, conversationId } = await askOrder(visitorToken, {
      orderNumber: '2026001234',
    });
    expect(webhookCalls).toEqual([]);
    expect(toolResult).toContain('needsVerification');
    expect(toolResult).not.toMatch(/shipped|PPL/);
    expect(await storedCalls(shop, conversationId)).toEqual([
      expect.objectContaining({ tool: 'get_order_status', status: 'ok' }),
    ]);
  });

  it('number and the right e-mail: one signed lookup with the e-mail as proof', async () => {
    const visitorToken = await token(shop.siteKey);
    const { toolResult, conversationId } = await askOrder(visitorToken, {
      orderNumber: '2026001234',
      email: 'jana.novakova@example.com',
    });
    expect(webhookCalls).toEqual([
      {
        signed: true,
        body: expect.objectContaining({
          type: 'order_lookup',
          orderNumber: '2026001234',
          email: 'jana.novakova@example.com',
        }),
      },
    ]);
    expect(webhookCalls[0]?.body.customerId).toBeUndefined();
    expect(toolResult).toContain('shipped');
    // Stored without the e-mail or the order number.
    const [call] = await storedCalls(shop, conversationId);
    expect(call).toMatchObject({ tool: 'get_order_status', status: 'ok' });
    expect(JSON.stringify(call?.arguments)).not.toMatch(/jana|2026001234/);
  });

  it('a wrong e-mail gets the same answer as an unknown number', async () => {
    const visitorToken = await token(shop.siteKey);
    const wrong = await askOrder(visitorToken, {
      orderNumber: '2026001234',
      email: 'petr.svoboda@example.com',
    });
    const unknown = await askOrder(visitorToken, {
      orderNumber: '2026009999',
      email: 'jana.novakova@example.com',
    });
    expect(wrong.toolResult).not.toMatch(/shipped|PPL/);
    expect(wrong.toolResult.replace(/toolu_\d+_\d+/, '')).toBe(
      unknown.toolResult.replace(/toolu_\d+_\d+/, ''),
    );
  });

  it('a verified customer needs only the number, and sees only their own orders', async () => {
    const visitorToken = await token(shop.siteKey, { customer: customer('cust-1001') });
    const own = await askOrder(visitorToken, { orderNumber: '2026001234' });
    expect(own.toolResult).toContain('shipped');
    const foreign = await askOrder(visitorToken, { orderNumber: '2026001250' });
    expect(foreign.toolResult).not.toContain('processing');
    expect(webhookCalls.map((c) => [c.body.customerId, c.body.email])).toEqual([
      ['cust-1001', undefined],
      ['cust-1001', undefined],
    ]);
  });

  it('is not offered, and does nothing, for a site without the orders capability', async () => {
    const visitorToken = await token(noOrders.siteKey);
    const { requests, toolResult } = await askOrder(visitorToken, {
      orderNumber: '2026001234',
      email: 'jana.novakova@example.com',
    });
    expect(requests[0]?.tools?.map((t) => ('name' in t ? t.name : ''))).not.toContain(
      'get_order_status',
    );
    expect(toolResult).toContain('unknown tool');
    expect(webhookCalls).toEqual([]);
  });

  it('a shop answer with extra fields passes nothing on and is stored as an error', async () => {
    answerWith = () => ({ order: { ...ORDERS[0]?.order, total: 4990, address: 'Praha' } });
    const visitorToken = await token(shop.siteKey);
    const { toolResult, conversationId } = await askOrder(visitorToken, {
      orderNumber: '2026001234',
      email: 'jana.novakova@example.com',
    });
    expect(toolResult).not.toMatch(/4990|Praha|shipped/);
    expect(await storedCalls(shop, conversationId)).toEqual([
      expect.objectContaining({ tool: 'get_order_status', status: 'error' }),
    ]);
  });

  it('limits lookups per visitor, without calling the shop', async () => {
    const visitorToken = await token(shop.siteKey);
    const input = { orderNumber: '2026009999', email: 'guess@example.com' };
    for (let i = 0; i < 3; i++) await askOrder(visitorToken, input);
    expect(webhookCalls).toHaveLength(3);
    const fourth = await askOrder(visitorToken, input);
    expect(fourth.toolResult).toContain('Too many order lookups');
    expect(webhookCalls).toHaveLength(3);
  });
});
