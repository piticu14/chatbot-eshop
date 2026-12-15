import { asc, createApiKey, eq, schema } from '@eshop-chat/db';
import { createTestShop, setTenantStatus, type TestShop } from '@eshop-chat/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Api, errorCode, ORIGIN, startApi, urls } from './harness.ts';

let api: Api;
let shop: TestShop;
let key: string;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api?.close());
beforeEach(async () => {
  shop = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
  key = await newKey(shop);
});

const newKey = async (s: TestShop) =>
  (await api.database.withTenant(s.tenantId, (tx) => createApiKey(tx, s))).key;
const send = (method: string, path: string, body?: unknown, token = key, target = api) =>
  fetch(`${target.base}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body),
  });
const product = {
  name: 'Boty Trail',
  url: 'https://shop.example/p/1',
  price: { amount: 2290, currency: 'CZK', vatIncluded: true },
  availability: 'in_stock',
};
const page = { url: 'https://shop.example/doprava', title: 'Doprava', text: 'PPL 99 Kč' };
const rows = (table: typeof schema.products | typeof schema.pages, s = shop) =>
  api.database.withTenant(s.tenantId, (tx) =>
    tx
      .select()
      .from(table as typeof schema.products)
      .orderBy(asc(table.externalId)),
  );

describe('products', () => {
  it('adds, updates, recognises unchanged data and deletes', async () => {
    const path = '/v1/catalog/products/SKU-1';
    const put = async (body: object) => (await send('PUT', path, body)).json();
    expect(await put(product)).toEqual({ status: 'added' });
    expect(await put(product)).toEqual({ status: 'unchanged' });
    expect(await put({ ...product, availability: 'out_of_stock' })).toEqual({ status: 'changed' });
    expect((await send('DELETE', path)).status).toBe(204);
    expect((await send('DELETE', path)).status).toBe(204);
    expect(await rows(schema.products)).toMatchObject([
      {
        externalId: 'SKU-1',
        availability: 'out_of_stock',
        language: 'cs',
        deletedAt: expect.any(Date),
      },
    ]);
  });

  it('accepts any characters in the ID', async () => {
    const id = 'a/b c:ř?#%';
    const response = await send('PUT', `/v1/catalog/products/${encodeURIComponent(id)}`, product);
    expect(response.status).toBe(200);
    expect((await rows(schema.products))[0]?.externalId).toBe(id);
  });

  it('takes a batch and reports each bad item', async () => {
    const response = await send('POST', '/v1/catalog/products:batch', {
      products: [
        { ...product, externalId: '1' },
        { ...product, externalId: '2', url: 'javascript:alert(1)' },
        { ...product, externalId: '1' },
        null,
      ],
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      added: 1,
      changed: 0,
      unchanged: 0,
      errors: [
        { index: 1, externalId: '2', message: expect.stringContaining('url') },
        { index: 2, externalId: '1', message: expect.stringContaining('repeated') },
        { index: 3, message: expect.any(String) },
      ],
    });
    expect(await rows(schema.products)).toHaveLength(1);
  });

  it.each([
    ['an unknown field', { ...product, tenantId: 'ten_x' }],
    ['an ID in the body', { ...product, externalId: 'x' }],
    ['no product', []],
    ['broken JSON', '{'],
  ])('rejects %s', async (_name, body) => {
    const response = await send('PUT', '/v1/catalog/products/1', body);
    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe('invalid_request');
    expect(await rows(schema.products)).toEqual([]);
  });
});

it('saves and deletes pages', async () => {
  expect(await (await send('PUT', '/v1/content/doprava', page)).json()).toEqual({
    status: 'added',
  });
  expect(await rows(schema.pages)).toMatchObject([{ externalId: 'doprava', kind: 'shipping' }]);
  expect((await send('DELETE', '/v1/content/doprava')).status).toBe(204);
  expect(await rows(schema.pages)).toMatchObject([{ deletedAt: expect.any(Date) }]);
});

describe('access', () => {
  const path = '/v1/catalog/products/1';

  it('rejects missing, wrong, revoked and public keys alike', async () => {
    const revoked = await newKey(shop);
    await api.database.withTenant(shop.tenantId, (tx) =>
      tx
        .update(schema.apiKeys)
        .set({ revokedAt: new Date() })
        .where(eq(schema.apiKeys.hint, revoked.slice(-4))),
    );
    const visitor = await api.session(shop.siteKey);
    for (const token of ['', `sk_live_${'a'.repeat(43)}`, revoked, shop.siteKey, visitor]) {
      const response = await send('PUT', path, product, token);
      expect(response.status).toBe(401);
      expect(await errorCode(response)).toBe('invalid_api_key');
    }
    expect((await api.post('/v1/chat/messages', { text: 'x' }, { token: key })).status).toBe(401);
  });

  it("never touches another shop's items", async () => {
    const other = await createTestShop(urls.owner, { allowedOrigins: [] });
    const otherKey = await newKey(other);
    await send('PUT', path, product);
    await send('PUT', path, { ...product, name: 'Cizí' }, otherKey);
    await send('DELETE', path, undefined, otherKey);
    expect(await rows(schema.products)).toMatchObject([{ name: 'Boty Trail', deletedAt: null }]);
  });

  it('rejects an inactive shop', async () => {
    await setTenantStatus(urls.owner, shop.tenantId, 'suspended');
    const response = await send('PUT', path, product);
    expect([response.status, await errorCode(response)]).toEqual([403, 'shop_inactive']);
  });

  it('is not usable from a browser', async () => {
    const response = await fetch(`${api.base}${path}`, {
      method: 'OPTIONS',
      headers: { origin: ORIGIN, 'access-control-request-method': 'PUT' },
    });
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('limits requests per shop and per address, and the body size', async () => {
    const limited = await startApi({ RATE_LIMIT_PUSH_PER_SITE: 1 });
    const guarded = await startApi({ RATE_LIMIT_PUSH_PER_IP: 1 });
    try {
      expect((await send('PUT', path, product, key, limited)).status).toBe(200);
      expect((await send('PUT', path, product, key, limited)).status).toBe(429);
      expect((await send('PUT', path, product, 'x', guarded)).status).toBe(401);
      expect((await send('PUT', path, product, key, guarded)).status).toBe(429);
    } finally {
      await limited.close();
      await guarded.close();
    }
    const huge = { ...product, description: 'x'.repeat(11 * 1024 * 1024) };
    expect((await send('PUT', path, huge)).status).toBe(413);
  });
});
