import { setTimeout as sleep } from 'node:timers/promises';
import { schema } from '@eshop-chat/db';
import { createTestShop, type TestShop } from '@eshop-chat/db/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createGlobalSpend } from '../src/budget.ts';
import {
  type ChallengeVerifier,
  createTurnstileVerifier,
  SITEVERIFY_URL,
} from '../src/challenge.ts';
import { DAY_MS } from '../src/rate-limit.ts';
import { connectRedis } from '../src/redis.ts';
import { type Api, errorCode, ORIGIN, readEvents, startApi, urls } from './harness.ts';

/**
 * B-08 abuse protection against the real Redis and Postgres: daily limits, the Turnstile gate on
 * new sessions, the answer timeout and the platform's daily cap. Turnstile is a fake verifier here;
 * the real one is tested with a fake fetch at the end.
 */
let shop: TestShop;
beforeAll(async () => {
  shop = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
});

/** Accepts only the token `good`, and records what it was asked. */
function fakeVerifier() {
  const calls: { token: string; ip: string; hostname: string }[] = [];
  const verifier: ChallengeVerifier = {
    async verify(token, input) {
      calls.push({ token, ...input });
      return token === 'good';
    },
  };
  return { verifier, calls };
}

const openSession = (api: Api, ip: string, challengeToken?: string) =>
  api.post(
    '/v1/chat/sessions',
    { siteKey: shop.siteKey, ...(challengeToken ? { challengeToken } : {}) },
    { ip },
  );

async function send(api: Api, token: string, ip: string) {
  const response = await api.post('/v1/chat/messages', { text: 'Ahoj' }, { token, ip });
  await response.clone().text();
  return response;
}

describe('daily limits', () => {
  let api: Api;
  beforeAll(async () => {
    api = await startApi({
      RATE_LIMIT_MESSAGES_PER_VISITOR_DAY: 2,
      RATE_LIMIT_MESSAGES_PER_IP_DAY: 3,
    });
  });
  afterAll(() => api?.close());

  it('limits messages per visitor per day, with a retry time within a day', async () => {
    const token = await api.session(shop.siteKey);
    for (const _ of [1, 2]) expect((await send(api, token, '192.0.2.1')).status).toBe(200);
    const blocked = await send(api, token, '192.0.2.2');
    expect(blocked.status).toBe(429);
    const retryAfter = Number(blocked.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThan(60);
    expect(retryAfter).toBeLessThanOrEqual(DAY_MS / 1000);
  });

  it('limits messages per IP per day across new visitors', async () => {
    const ip = '192.0.2.10';
    for (const _ of [1, 2, 3]) {
      expect((await send(api, await api.session(shop.siteKey), ip)).status).toBe(200);
    }
    expect((await send(api, await api.session(shop.siteKey), ip)).status).toBe(429);
    expect((await send(api, await api.session(shop.siteKey), '192.0.2.11')).status).toBe(200);
  });

  it('keeps IP addresses in Redis for 24 hours at most (data-protection.md)', async () => {
    const keys = (await api.redis.keys(`${api.prefix}:*`)).filter((k) =>
      /:192\.0\.2\.\d+$/.test(k),
    );
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      const ttl = await api.redis.pttl(key);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(DAY_MS);
    }
  });
});

describe('Turnstile gate on new sessions', () => {
  let api: Api;
  let calls: ReturnType<typeof fakeVerifier>['calls'];
  beforeAll(async () => {
    const fake = fakeVerifier();
    calls = fake.calls;
    api = await startApi(
      { CHALLENGE_SESSIONS_PER_IP_HOUR: 2, CHALLENGE_MESSAGES_PER_IP_DAY: 2 },
      { challenge: { siteKey: '1x00000000000000000000AA', verifier: fake.verifier } },
    );
  });
  afterAll(() => api?.close());

  it('asks for a challenge after too many sessions from one IP, and only that IP', async () => {
    const ip = '192.0.2.20';
    for (const _ of [1, 2]) expect((await openSession(api, ip)).status).toBe(201);
    const challenged = await openSession(api, ip);
    expect(challenged.status).toBe(403);
    expect(await challenged.json()).toEqual({
      error: {
        code: 'challenge_required',
        message: expect.any(String),
        challenge: { provider: 'turnstile', siteKey: '1x00000000000000000000AA' },
      },
    });
    expect((await openSession(api, '192.0.2.21')).status).toBe(201);
    expect(calls).toEqual([]);
  });

  it('opens the session for a solved challenge and trusts the IP for a day', async () => {
    const ip = '192.0.2.30';
    for (const _ of [1, 2]) await openSession(api, ip);
    expect((await openSession(api, ip, 'bad')).status).toBe(403);
    expect((await openSession(api, ip, 'good')).status).toBe(201);
    expect(calls.at(-1)).toEqual({ token: 'good', ip, hostname: 'shop.example' });
    // Passed once: later sessions need no new challenge.
    expect((await openSession(api, ip)).status).toBe(201);
    const marks = await api.redis.keys(`${api.prefix}:human:${ip}`);
    expect(marks).toHaveLength(1);
    expect(await api.redis.pttl(marks[0] ?? '')).toBeLessThanOrEqual(DAY_MS);
  });

  it('asks for a challenge after too many messages from one IP today', async () => {
    const ip = '192.0.2.40';
    const { token } = (await (await openSession(api, ip)).json()) as { token: string };
    for (const _ of [1, 2, 3]) await send(api, token, ip);
    // The visitor that already has a token keeps it; a new one from this IP must prove itself.
    expect((await openSession(api, ip)).status).toBe(403);
  });

  it('refuses with 429 instead when no Turnstile keys are set', async () => {
    const plain = await startApi({ CHALLENGE_SESSIONS_PER_IP_HOUR: 1 });
    try {
      expect((await openSession(plain, '192.0.2.50')).status).toBe(201);
      const refused = await openSession(plain, '192.0.2.50', 'good');
      expect(refused.status).toBe(429);
      expect(await errorCode(refused)).toBe('rate_limited');
    } finally {
      await plain.close();
    }
  });
});

describe('answer timeout', () => {
  it('stops a slow answer, tells the shopper and stores it as failed with its usage', async () => {
    const api = await startApi({ ANSWER_TIMEOUT_MS: 300 });
    try {
      const target = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN] });
      let aborted = false;
      api.useModel({
        name: 'slow',
        async *stream({ signal, onReport }) {
          try {
            yield { type: 'text', text: 'Hledám… ' };
            await sleep(10_000, undefined, { signal });
          } finally {
            aborted = signal.aborted;
            onReport?.({
              model: 'claude-haiku-5-5',
              route: [],
              usage: { inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 },
              costUsd: 0.0001,
              inferenceGeo: 'global',
              toolCalls: [],
              toolRounds: 0,
              limits: [],
              prefetch: null,
              stopReason: null,
              unverifiedLinks: [],
              mismatchedLinks: [],
              sources: [],
            });
          }
        },
      });
      const started = performance.now();
      const events = await readEvents(
        await api.post(
          '/v1/chat/messages',
          { text: 'Ahoj' },
          { token: await api.session(target.siteKey) },
        ),
      );
      expect(performance.now() - started).toBeLessThan(3000);
      expect(aborted).toBe(true);
      expect(events.at(-2)).toEqual({ type: 'error', errorText: 'answer_timeout' });
      expect(events.some((e) => typeof e === 'object' && e.type === 'finish')).toBe(false);
      const stored = await api.database.withTenant(target.tenantId, (tx) =>
        tx.select().from(schema.messages),
      );
      expect(stored.find((m) => m.role === 'assistant')).toMatchObject({
        status: 'error',
        errorCode: 'timeout',
        content: 'Hledám… ',
        costUsd: 0.0001,
      });
    } finally {
      await api.close();
    }
  });
});

describe('global daily cost limit', () => {
  it('pauses answers for every shop once the day’s total is reached', async () => {
    const redis = await connectRedis('redis://127.0.0.1:16379');
    const globalSpend = createGlobalSpend(redis, `spend-test-${crypto.randomUUID()}`);
    const api = await startApi({ GLOBAL_DAILY_COST_LIMIT_USD: 1 }, { globalSpend });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const token = await api.session(shop.siteKey);
      expect((await send(api, token, '192.0.2.60')).status).toBe(200);
      await globalSpend.add(0.6);
      await globalSpend.add(0.4);
      expect(await globalSpend.today()).toBeCloseTo(1);
      const paused = await send(api, token, '192.0.2.60');
      expect(paused.status).toBe(503);
      expect(await errorCode(paused)).toBe('budget_exhausted');
    } finally {
      warn.mockRestore();
      await api.close();
      redis.disconnect();
    }
  });
});

describe('Turnstile siteverify client', () => {
  const answer = (body: object, status = 200) =>
    vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      Response.json(body, { status }),
    );
  const input = { ip: '192.0.2.1', hostname: 'shop.example' };

  it('posts the secret, token, IP and an idempotency key to siteverify', async () => {
    const fetchImpl = answer({ success: true, hostname: 'shop.example' });
    const verifier = createTurnstileVerifier('real-secret', fetchImpl as typeof fetch);
    expect(await verifier.verify('tok', input)).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe(SITEVERIFY_URL);
    expect(JSON.parse(String(init?.body))).toEqual({
      secret: 'real-secret',
      response: 'tok',
      remoteip: '192.0.2.1',
      idempotency_key: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  it('rejects a token solved on another website, a failed check and a network error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const other = answer({ success: true, hostname: 'evil.example' });
    expect(await createTurnstileVerifier('s', other as typeof fetch).verify('t', input)).toBe(
      false,
    );
    const failed = answer({ success: false, 'error-codes': ['timeout-or-duplicate'] });
    expect(await createTurnstileVerifier('s', failed as typeof fetch).verify('t', input)).toBe(
      false,
    );
    const down = answer({}, 500);
    expect(await createTurnstileVerifier('s', down as typeof fetch).verify('t', input)).toBe(false);
    const broken = vi.fn(async () => {
      throw new Error('network');
    });
    expect(await createTurnstileVerifier('s', broken as typeof fetch).verify('t', input)).toBe(
      false,
    );
    log.mockRestore();
  });

  it("accepts Cloudflare's test secret, whose answers always name example.com", async () => {
    const test = answer({ success: true, hostname: 'example.com' });
    const verifier = createTurnstileVerifier(
      '1x0000000000000000000000000000000AA',
      test as typeof fetch,
    );
    expect(await verifier.verify('XXXX.DUMMY.TOKEN.XXXX', input)).toBe(true);
  });
});
