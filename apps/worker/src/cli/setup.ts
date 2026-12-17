import { createSafeFetch } from '@eshop-chat/connectors';
import { connectDatabase, createSecretBox } from '@eshop-chat/db';
import { retrievalFromEnv } from '@eshop-chat/retrieval';
import { Redis } from 'ioredis';
import { loadConfig } from '../config.ts';
import { createHostLimiter } from '../host-limiter.ts';
import type { IndexSummary } from '../indexing.ts';
import type { SyncSummary } from '../sync.ts';

/** What the commands share. They use the same restricted database user as the worker. */
export async function openTools(extraPrivateHosts: string[] = []) {
  const config = loadConfig(process.env);
  const database = await connectDatabase({ url: config.DATABASE_URL, maxConnections: 2 });
  const redis = new Redis(config.REDIS_URL);
  const stop: AbortController = new AbortController();
  process.once('SIGINT', () => stop.abort(new Error('Stopped')));
  return {
    database,
    secrets: createSecretBox(config.SECRETS_ENCRYPTION_KEY),
    fetch: createSafeFetch({
      allowPrivateHosts: [...config.SYNC_ALLOW_PRIVATE_HOSTS, ...extraPrivateHosts],
    }),
    waitForHost: createHostLimiter(redis, stop.signal),
    /** The search index, as the worker builds it. Call `ensureCollection()` before use. */
    retrieval: () => retrievalFromEnv(config),
    stop,
    async close() {
      redis.disconnect();
      await database.close();
    },
  };
}

export function describeIndexSummary(s: IndexSummary): string {
  const parts = [`${s.indexed} indexed`, `${s.removed} removed`];
  if (s.changedMeanwhile > 0) parts.push(`${s.changedMeanwhile} changed meanwhile (next run)`);
  return parts.join(', ');
}

export function describeSummary(s: SyncSummary): string {
  if (s.status === 'unchanged') return 'nothing changed since the last sync';
  const parts = [
    `${s.added} added`,
    `${s.changed} changed`,
    `${s.deleted} deleted`,
    `${s.unchanged} unchanged`,
  ];
  if (s.skipped > 0) parts.push(`${s.skipped} skipped`);
  if (s.held > 0)
    parts.push(`${s.held} missing but kept: check the source, then --confirm-deletions`);
  return parts.join(', ');
}
