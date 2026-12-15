import type { Redis } from 'ioredis';
import { ApiError, logError } from './errors.ts';

const WINDOW_MS = 60_000;

/** Counts the request and starts the window in one step, so a key can never lose its expiry. */
const HIT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return {count, redis.call('PTTL', KEYS[1])}`;

export interface RateLimiter {
  /** Throws 429 above `limit` requests per minute, and 503 if Redis cannot answer. */
  hit(scope: string, id: string, limit: number): Promise<void>;
}

export function createRateLimiter(redis: Redis, prefix = 'rate'): RateLimiter {
  return {
    async hit(scope, id, limit) {
      let count: number;
      let ttl: number;
      try {
        [count, ttl] = (await redis.eval(HIT, 1, `${prefix}:${scope}:${id}`, WINDOW_MS)) as [
          number,
          number,
        ];
      } catch (error) {
        // Fail closed: without limits, the public chat could spend without control.
        logError('Rate limiter unavailable', error);
        throw new ApiError(
          503,
          'temporarily_unavailable',
          'The service is temporarily unavailable',
          {
            'retry-after': '10',
          },
        );
      }
      if (count > limit) {
        throw new ApiError(429, 'rate_limited', 'Too many requests', {
          'retry-after': String(Math.max(1, Math.ceil(ttl / 1000))),
        });
      }
    },
  };
}
