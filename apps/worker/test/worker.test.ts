import { captureLogs } from '@eshop-chat/observability/testing';
import { Redis } from 'ioredis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { createHostLimiter } from '../src/host-limiter.ts';
import type { IndexRequest, IndexSummary } from '../src/indexing.ts';
import type { SyncRequest, SyncSummary } from '../src/sync.ts';
import { startWorker } from '../src/worker.ts';

// Job failures log errors on purpose here; keep them out of the test output.
captureLogs();

let redis: Redis;
let prefix: string;
beforeEach(() => {
  redis = new Redis('redis://127.0.0.1:16379', { maxRetriesPerRequest: null });
  prefix = `test-${crypto.randomUUID()}`;
});
afterEach(async () => {
  const keys = await redis.keys(`${prefix}*`);
  if (keys.length > 0) await redis.del(keys);
  redis.disconnect();
  vi.restoreAllMocks();
});

const noIndexing = { indexed: 0, removed: 0, changedMeanwhile: 0 };
const start = (
  due: { tenantId: string; sourceId: string }[],
  sync: (r: SyncRequest) => Promise<SyncSummary | undefined>,
  indexing: {
    waiting?: { tenantId: string; siteId: string }[];
    index?: (r: IndexRequest) => Promise<IndexSummary>;
  } = {},
) =>
  startWorker({
    redis,
    prefix,
    database: {
      listDueSources: async () => due,
      listUnindexedSites: async () => indexing.waiting ?? [],
    },
    sync,
    index: indexing.index ?? (async () => noIndexing),
    concurrency: 4,
    shutdown: new AbortController(),
    scanEveryMs: 100,
    retryDelayMs: 10,
  });

describe('startWorker', () => {
  it('runs a due source once at a time, however often it is found', async () => {
    let finish = () => {};
    const sync = vi.fn(
      () => new Promise<undefined>((resolve) => (finish = () => resolve(undefined))),
    );
    const source = { tenantId: 'ten_1', sourceId: 'src_1' };
    const worker = await start([source], sync);
    await vi.waitFor(() => expect(sync).toHaveBeenCalled(), 5000);
    await new Promise((r) => setTimeout(r, 500));
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith(expect.objectContaining(source));
    finish();
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2), 5000);
    finish();
    await worker.close();
  });

  it('indexes a waiting site once at a time, however often it is found', async () => {
    let finish = () => {};
    const index = vi.fn(
      (_: IndexRequest) =>
        new Promise<IndexSummary>((resolve) => (finish = () => resolve(noIndexing))),
    );
    const site = { tenantId: 'ten_1', siteId: 'site_1' };
    const worker = await start([], async () => undefined, { waiting: [site], index });
    await vi.waitFor(() => expect(index).toHaveBeenCalled(), 5000);
    await new Promise((r) => setTimeout(r, 500));
    expect(index).toHaveBeenCalledTimes(1);
    expect(index).toHaveBeenCalledWith(expect.objectContaining(site));
    finish();
    await vi.waitFor(() => expect(index).toHaveBeenCalledTimes(2), 5000);
    finish();
    await worker.close();
  });

  it('retries twice and says which attempt is the last', async () => {
    const due = [{ tenantId: 'ten_1', sourceId: 'src_1' }];
    const last: (boolean | undefined)[] = [];
    const worker = await start(due, async (request) => {
      last.push(request.isLastAttempt);
      if (request.isLastAttempt) due.length = 0;
      throw new Error('down');
    });
    await vi.waitFor(() => expect(last).toEqual([false, false, true]), 5000);
    await worker.close();
  });

  it('stops a running sync on shutdown', async () => {
    let running: AbortSignal | undefined;
    const worker = await start([{ tenantId: 'ten_1', sourceId: 'src_1' }], async ({ signal }) => {
      running = signal;
      await new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
      return undefined;
    });
    await vi.waitFor(() => expect(running).toBeDefined(), 5000);
    await worker.close();
    expect(running?.aborted).toBe(true);
  });
});

it('spaces out requests to one host, also across processes', async () => {
  const signal = new AbortController().signal;
  const [a, b] = [
    createHostLimiter(redis, signal, prefix),
    createHostLimiter(redis, signal, prefix),
  ];
  const started = performance.now();
  await Promise.all([a('shop.example', 150), b('shop.example', 150), a('shop.example', 150)]);
  expect(performance.now() - started).toBeGreaterThanOrEqual(295);
  const other = performance.now();
  await a('other.example', 150);
  expect(performance.now() - other).toBeLessThan(100);
});

it('refuses private hosts in production', () => {
  const env = {
    DATABASE_URL: 'postgres://x@127.0.0.1/x',
    REDIS_URL: 'redis://127.0.0.1',
    SECRETS_ENCRYPTION_KEY: 'AAAA',
    QDRANT_URL: 'http://127.0.0.1:16333',
    VOYAGE_API_KEY: 'voyage-key',
    SYNC_ALLOW_PRIVATE_HOSTS: '127.0.0.1:5173, localhost:1',
  };
  expect(loadConfig(env).SYNC_ALLOW_PRIVATE_HOSTS).toEqual(['127.0.0.1:5173', 'localhost:1']);
  expect(() => loadConfig({ ...env, NODE_ENV: 'production' })).toThrow('SYNC_ALLOW_PRIVATE_HOSTS');
});

it('needs a Voyage key in production only', () => {
  const env = {
    DATABASE_URL: 'postgres://x@127.0.0.1/x',
    REDIS_URL: 'redis://127.0.0.1',
    SECRETS_ENCRYPTION_KEY: 'AAAA',
    QDRANT_URL: 'http://127.0.0.1:16333',
  };
  expect(loadConfig(env).VOYAGE_API_KEY).toBeUndefined();
  expect(() => loadConfig({ ...env, NODE_ENV: 'production' })).toThrow('VOYAGE_API_KEY');
  expect(() => loadConfig({ ...env, QDRANT_URL: '' })).toThrow('QDRANT_URL');
});
