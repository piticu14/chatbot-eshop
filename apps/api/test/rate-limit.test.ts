import { createTestShop, type TestShop } from '@eshop-chat/db/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Api, errorCode, ORIGIN, startApi, urls } from './harness.ts';

let shop: TestShop;
let api: Api;

beforeAll(async () => {
  shop = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
  api = await startApi({
    RATE_LIMIT_SESSIONS_PER_IP: 3,
    RATE_LIMIT_MESSAGES_PER_VISITOR: 2,
    RATE_LIMIT_MESSAGES_PER_IP: 4,
    RATE_LIMIT_MESSAGES_PER_TENANT: 6,
  });
});
afterAll(() => api?.close());

async function visitor(siteKey: string, ip: string) {
  const response = await api.post('/v1/chat/sessions', { siteKey }, { ip });
  const { token } = (await response.json()) as { token: string };
  return async (from = ip) => {
    const sent = await api.post('/v1/chat/messages', { text: 'Ahoj' }, { token, ip: from });
    await sent.clone().text();
    return sent;
  };
}

async function newShop() {
  return (await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] })).siteKey;
}

describe('rate limits', () => {
  it('limits new sessions per IP and says when to retry', async () => {
    const open = (ip: string) => api.post('/v1/chat/sessions', { siteKey: shop.siteKey }, { ip });
    for (let i = 0; i < 3; i++) expect((await open('198.51.100.1')).status).toBe(201);
    const blocked = await open('198.51.100.1');
    expect(blocked.status).toBe(429);
    expect(await errorCode(blocked)).toBe('rate_limited');
    const retryAfter = Number(blocked.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect((await open('198.51.100.2')).status).toBe(201);
  });

  it('limits messages per visitor, even when the IP changes', async () => {
    const send = await visitor(await newShop(), '198.51.100.10');
    expect((await send()).status).toBe(200);
    expect((await send('198.51.100.11')).status).toBe(200);
    expect((await send('198.51.100.12')).status).toBe(429);
  });

  it('limits messages per IP across visitors', async () => {
    const siteKey = await newShop();
    const ip = '198.51.100.20';
    const [a, b, c] = [
      await visitor(siteKey, ip),
      await visitor(siteKey, ip),
      await visitor(siteKey, ip),
    ];
    for (const send of [a, a, b, b]) expect((await send()).status).toBe(200);
    expect((await c()).status).toBe(429);
  });

  it('limits messages per shop without affecting other shops', async () => {
    const siteKey = await newShop();
    for (let i = 0; i < 3; i++) {
      const send = await visitor(siteKey, `198.51.100.3${i}`);
      expect((await send()).status).toBe(200);
      expect((await send()).status).toBe(200);
      // Blocked by the visitor limit; must not count against the shop.
      expect((await send()).status).toBe(429);
    }
    expect((await (await visitor(siteKey, '198.51.100.39'))()).status).toBe(429);
    expect((await (await visitor(await newShop(), '198.51.100.39'))()).status).toBe(200);
  });

  it('keeps per-minute IP counters for a minute at most', async () => {
    const keys = await api.redis.keys('test-*:*-ip:198.51.100.*');
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      const ttl = await api.redis.pttl(key);
      expect(ttl).not.toBe(-1);
      expect(ttl).toBeLessThanOrEqual(60_000);
    }
  });

  it('refuses with 503 when Redis is down', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = await startApi();
    broken.redis.disconnect();
    const response = await broken.post('/v1/chat/sessions', { siteKey: shop.siteKey });
    expect(response.status).toBe(503);
    expect(await errorCode(response)).toBe('temporarily_unavailable');
    expect((await fetch(`${broken.base}/healthz`)).status).toBe(200);
    await broken.close();
    log.mockRestore();
  });
});
