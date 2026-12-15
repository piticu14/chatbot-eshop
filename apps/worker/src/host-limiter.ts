import { setTimeout as sleep } from 'node:timers/promises';
import type { SyncContext } from '@eshop-chat/connectors';
import type { Redis } from 'ioredis';

/** Books the host's next free slot and returns how long to wait for it. */
const BOOK = `
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
local slot = math.max(now, tonumber(redis.call('GET', KEYS[1]) or '0'))
local next = slot + tonumber(ARGV[1])
redis.call('SET', KEYS[1], string.format('%d', next), 'PX', next - now)
return slot - now`;

/** Spaces out requests to one host across all jobs and worker processes. */
export function createHostLimiter(
  redis: Redis,
  signal: AbortSignal,
  prefix = 'sync-host',
): SyncContext<unknown>['waitForHost'] {
  return async (host, intervalMs) => {
    const wait = Number(await redis.eval(BOOK, 1, `${prefix}:${host}`, intervalMs));
    if (wait > 0) await sleep(wait, undefined, { signal });
  };
}
