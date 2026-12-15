import { createSafeFetch } from '@eshop-chat/connectors';
import { connectDatabase, createSecretBox } from '@eshop-chat/db';
import { Redis } from 'ioredis';
import { loadConfig } from '../config.ts';
import { createHostLimiter } from '../host-limiter.ts';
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
    stop,
    async close() {
      redis.disconnect();
      await database.close();
    },
  };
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
