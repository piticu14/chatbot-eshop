import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrderLookup, OrderLookupError } from '../src/orders/lookup.ts';
import {
  newSiteSecret,
  signCustomer,
  signWebhook,
  verifyCustomer,
  verifyWebhook,
} from '../src/orders/signing.ts';
import { createSafeFetch } from '../src/safe-fetch.ts';

/** Guide B-10: signatures (against the published test vectors) and the order-lookup webhook client. */

const vectors = JSON.parse(
  readFileSync(
    new URL('../../../docs/integration-guide/test-vectors.json', import.meta.url),
    'utf8',
  ),
);
const secret: string = vectors.siteSecret;

describe('signatures', () => {
  it('match the published test vectors', () => {
    const c = vectors.customer;
    expect(signCustomer(secret, c.id, c.issuedAt)).toBe(c.signature);
    const n = vectors.nonAscii;
    expect(signCustomer(secret, n.id, n.issuedAt)).toBe(n.signature);
    const w = vectors.webhook;
    expect(signWebhook(secret, w.body, w.timestamp)).toBe(w.header);
    expect(verifyWebhook(secret, w.header, w.body, w.timestamp + 60)).toBe(true);
  });

  it('accept a fresh customer signature and reject forged, expired and future ones', () => {
    const c = vectors.customer;
    const identity = { id: c.id, issuedAt: c.issuedAt, signature: c.signature };
    expect(verifyCustomer(secret, identity, c.issuedAt + 60)).toBe('ok');
    expect(verifyCustomer(secret, identity, c.issuedAt + 24 * 3600)).toBe('ok');
    expect(verifyCustomer(secret, identity, c.issuedAt + 24 * 3600 + 1)).toBe('expired');
    expect(verifyCustomer(secret, identity, c.issuedAt - 301)).toBe('not_yet_valid');
    // Another customer's ID with this signature, another secret, a changed time, garbage.
    expect(verifyCustomer(secret, { ...identity, id: 'cust-1002' }, c.issuedAt)).toBe(
      'bad_signature',
    );
    expect(verifyCustomer(newSiteSecret(), identity, c.issuedAt)).toBe('bad_signature');
    expect(verifyCustomer(secret, { ...identity, issuedAt: c.issuedAt + 1 }, c.issuedAt)).toBe(
      'bad_signature',
    );
    expect(
      verifyCustomer(secret, { ...identity, signature: c.signature.toUpperCase() }, c.issuedAt),
    ).toBe('bad_signature');
  });

  it('reject a webhook signature that is old, changed or for another body', () => {
    const w = vectors.webhook;
    expect(verifyWebhook(secret, w.header, w.body, w.timestamp + 301)).toBe(false);
    expect(verifyWebhook(secret, w.header, `${w.body} `, w.timestamp)).toBe(false);
    expect(verifyWebhook(secret, w.header.replace('t=1', 't=2'), w.body, w.timestamp)).toBe(false);
    expect(verifyWebhook(secret, undefined, w.body, w.timestamp)).toBe(false);
    expect(verifyWebhook(newSiteSecret(), w.header, w.body, w.timestamp)).toBe(false);
  });

  it('new site secrets are long, random and recognisable', () => {
    const a = newSiteSecret();
    expect(a).toMatch(/^ssk_[A-Za-z0-9_-]{43}$/);
    expect(newSiteSecret()).not.toBe(a);
  });
});

describe('order lookup webhook', () => {
  type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void;
  let handler: Handler = (_q, _b, s) => s.end();
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => handler(req, body, res));
  });
  let url = '';
  let host = '';
  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    url = `http://${host}/order-lookup`;
  });
  afterAll(() => server.close());

  const now = 1766000100;
  const lookup = () =>
    createOrderLookup({ fetch: createSafeFetch({ allowPrivateHosts: [host] }), now: () => now });
  const order = { number: '2026001234', status: 'shipped', carrier: 'PPL' };
  const json = (res: ServerResponse, status: number, value: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(value));
  };

  it('sends one signed POST with exactly one proof and returns the order', async () => {
    const seen: { method: string | undefined; body: string; signature: string | undefined }[] = [];
    handler = (req, body, res) => {
      seen.push({
        method: req.method,
        body,
        signature: req.headers['x-eshopchat-signature'] as string,
      });
      json(res, 200, { order });
    };
    const result = await lookup()({
      url,
      secret,
      orderNumber: '2026001234',
      proof: { email: 'jana.novakova@example.com' },
    });
    expect(result).toEqual(order);
    const [call] = seen;
    expect(call?.method).toBe('POST');
    expect(verifyWebhook(secret, call?.signature, call?.body ?? '', now)).toBe(true);
    const sent = JSON.parse(call?.body ?? '{}');
    expect(sent).toMatchObject({ type: 'order_lookup', orderNumber: '2026001234' });
    expect(sent.email).toBe('jana.novakova@example.com');
    expect(sent.customerId).toBeUndefined();
  });

  it('returns null when the shop finds no matching order', async () => {
    handler = (_q, _b, res) => json(res, 200, { order: null });
    const result = await lookup()({ url, secret, orderNumber: '1', proof: { customerId: 'c' } });
    expect(result).toBeNull();
  });

  it.each([
    ['extra order fields (prices, address)', { order: { ...order, total: 4990, address: 'x' } }],
    ['extra top-level fields', { order, customer: { email: 'x@example.com' } }],
    ['another order number', { order: { ...order, number: '2026001250' } }],
    ['no order key', {}],
  ])('rejects an answer with %s', async (_name, answer) => {
    handler = (_q, _b, res) => json(res, 200, answer);
    await expect(
      lookup()({ url, secret, orderNumber: '2026001234', proof: { customerId: 'c' } }),
    ).rejects.toBeInstanceOf(OrderLookupError);
  });

  it('fails on HTTP errors and does not follow a redirect', async () => {
    let calls = 0;
    handler = (_q, _b, res) => {
      calls++;
      res.writeHead(307, { location: `${url}?again` });
      res.end();
    };
    await expect(
      lookup()({ url, secret, orderNumber: '1', proof: { customerId: 'c' } }),
    ).rejects.toThrow('HTTP 307');
    expect(calls).toBe(1);
    handler = (_q, _b, res) => json(res, 500, { order });
    await expect(
      lookup()({ url, secret, orderNumber: '1', proof: { customerId: 'c' } }),
    ).rejects.toThrow('HTTP 500');
  });

  it('refuses private addresses that were not allowed (SSRF)', async () => {
    const strict = createOrderLookup({ fetch: createSafeFetch() });
    await expect(
      strict({ url, secret, orderNumber: '1', proof: { customerId: 'c' } }),
    ).rejects.toBeInstanceOf(OrderLookupError);
  });

  it('limits the answer size', async () => {
    handler = (_q, _b, res) =>
      json(res, 200, { order: { ...order, statusText: 'x'.repeat(70_000) } });
    await expect(
      lookup()({ url, secret, orderNumber: '2026001234', proof: { customerId: 'c' } }),
    ).rejects.toBeInstanceOf(OrderLookupError);
  });
});
