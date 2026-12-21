import { generateKeyPairSync } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { type AnswerModel, createFakeModel } from '@eshop-chat/agent';
import { connectDatabase } from '@eshop-chat/db';
import { testDatabaseUrls } from '@eshop-chat/db/testing';
import { captureLogs } from '@eshop-chat/observability/testing';
import { serve } from '@hono/node-server';
import type { Redis } from 'ioredis';
import { type AppDependencies, createApp } from '../src/app.ts';
import { createRateLimiter } from '../src/rate-limit.ts';
import { connectRedis } from '../src/redis.ts';
import { createVisitorTokens } from '../src/visitor-token.ts';

export const urls = testDatabaseUrls('api');
/** Log lines go here instead of the console (B-11), so tests can check them. */
export const logs = captureLogs();
export const ORIGIN = 'https://shop.example';

export function newKeys() {
  const pair = generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
    publicKeyEncoding: { type: 'spki', format: 'der' },
  });
  return {
    privateKey: pair.privateKey.toString('base64'),
    publicKey: pair.publicKey.toString('base64'),
  };
}

export type Api = Awaited<ReturnType<typeof startApi>>;

/** Runs the real server on a free port, with the real Postgres and Redis and a replaceable model. */
export async function startApi(
  limits: Partial<AppDependencies['config']> = {},
  extra: Pick<
    AppDependencies,
    'searchIndex' | 'challenge' | 'globalSpend' | 'orders' | 'merchant'
  > = {},
) {
  const keys = newKeys();
  const database = await connectDatabase({ url: urls.app });
  const redis: Redis = await connectRedis('redis://127.0.0.1:16379');
  const tokens = await createVisitorTokens(keys);
  let model: AnswerModel = createFakeModel({ delayMs: 1 });
  /** This server's Redis keys start with it, so tests can tell them from earlier runs' keys. */
  const prefix = `test-${crypto.randomUUID()}`;
  const app = createApp({
    config: {
      TRUSTED_PROXY_HOPS: 1,
      RATE_LIMIT_SESSIONS_PER_IP: 1000,
      RATE_LIMIT_MESSAGES_PER_VISITOR: 1000,
      RATE_LIMIT_MESSAGES_PER_IP: 1000,
      RATE_LIMIT_MESSAGES_PER_TENANT: 1000,
      RATE_LIMIT_PUSH_PER_SITE: 1000,
      RATE_LIMIT_PUSH_PER_IP: 1000,
      DEFAULT_TENANT_MONTHLY_BUDGET_USD: 1000,
      ANSWER_MAX_COST_USD: 0.05,
      ANSWER_TIMEOUT_MS: 45_000,
      RATE_LIMIT_MESSAGES_PER_VISITOR_DAY: 1000,
      RATE_LIMIT_MESSAGES_PER_IP_DAY: 1000,
      CHALLENGE_SESSIONS_PER_IP_HOUR: 1000,
      CHALLENGE_MESSAGES_PER_IP_DAY: 1000,
      RATE_LIMIT_ORDER_LOOKUPS_PER_VISITOR_HOUR: 1000,
      RATE_LIMIT_ORDER_LOOKUPS_PER_SITE_HOUR: 1000,
      ...limits,
    },
    database,
    rateLimiter: createRateLimiter(redis, prefix),
    tokens,
    model: {
      get name() {
        return model.name;
      },
      stream: (request) => model.stream(request),
    },
    ...extra,
  });
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const s = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const post = (
    path: string,
    body: unknown,
    options: { origin?: string | null; token?: string; ip?: string; signal?: AbortSignal } = {},
  ) => {
    const headers = new Headers({ 'content-type': 'application/json' });
    const origin = options.origin === undefined ? ORIGIN : options.origin;
    if (origin) headers.set('origin', origin);
    if (options.token) headers.set('authorization', `Bearer ${options.token}`);
    headers.set('x-forwarded-for', options.ip ?? '203.0.113.1');
    return fetch(`${base}${path}`, {
      method: 'POST',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body),
      signal: options.signal ?? null,
    });
  };

  return {
    base,
    database,
    keys,
    redis,
    prefix,
    tokens,
    post,
    useModel(next: AnswerModel) {
      model = next;
    },
    async session(siteKey: string): Promise<string> {
      const response = await post('/v1/chat/sessions', { siteKey });
      if (response.status !== 201) throw new Error(`No session: ${response.status}`);
      return ((await response.json()) as { token: string }).token;
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await database.close();
      redis.disconnect();
    },
  };
}

/** Parses the SSE body: JSON parts plus the literal `[DONE]`. */
export async function readEvents(
  response: Response,
): Promise<(Record<string, unknown> | string)[]> {
  return (await response.text())
    .split('\n\n')
    .filter(Boolean)
    .map((event) => {
      const data = event.replace(/^data: /, '');
      return data === '[DONE]' ? data : JSON.parse(data);
    });
}

export async function errorCode(response: Response): Promise<unknown> {
  return ((await response.json()) as { error: { code: string } }).error.code;
}
