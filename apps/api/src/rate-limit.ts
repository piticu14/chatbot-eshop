import type { Redis } from 'ioredis';
import { ApiError, logError } from './errors.ts';

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** Counts the request and starts the window in one step, so a key can never lose its expiry. */
const HIT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return {count, redis.call('PTTL', KEYS[1])}`;

export interface RateLimiter {
  /**
   * Throws 429 above `limit` requests per window (one minute by default), and 503 if Redis cannot
   * answer. A window starts with its first request.
   */
  hit(scope: string, id: string, limit: number, windowMs?: number): Promise<void>;
  /** Counts without a limit and returns the count in the window (abuse signals, B-08). */
  count(scope: string, id: string, windowMs: number): Promise<number>;
  /** The current count, without counting. */
  peek(scope: string, id: string): Promise<number>;
  /** Sets a flag for a while, e.g. "this IP passed a challenge". */
  mark(scope: string, id: string, ttlMs: number): Promise<void>;
  isMarked(scope: string, id: string): Promise<boolean>;
}

/** Fail closed: without limits, the public chat could spend without control. */
function unavailable(error: unknown): never {
  logError('Rate limiter unavailable', error);
  throw new ApiError(503, 'temporarily_unavailable', 'The service is temporarily unavailable', {
    'retry-after': '10',
  });
}

export function createRateLimiter(redis: Redis, prefix = 'rate'): RateLimiter {
  const key = (scope: string, id: string) => `${prefix}:${scope}:${id}`;
  const increment = async (scope: string, id: string, windowMs: number) => {
    try {
      return (await redis.eval(HIT, 1, key(scope, id), windowMs)) as [number, number];
    } catch (error) {
      unavailable(error);
    }
  };
  return {
    async hit(scope, id, limit, windowMs = MINUTE_MS) {
      const [count, ttl] = await increment(scope, id, windowMs);
      if (count > limit) {
        throw new ApiError(429, 'rate_limited', 'Too many requests', {
          'retry-after': String(Math.max(1, Math.ceil(ttl / 1000))),
        });
      }
    },
    async count(scope, id, windowMs) {
      return (await increment(scope, id, windowMs))[0];
    },
    async peek(scope, id) {
      try {
        return Number((await redis.get(key(scope, id))) ?? 0);
      } catch (error) {
        unavailable(error);
      }
    },
    async mark(scope, id, ttlMs) {
      try {
        await redis.set(key(scope, id), '1', 'PX', ttlMs);
      } catch (error) {
        unavailable(error);
      }
    },
    async isMarked(scope, id) {
      try {
        return (await redis.exists(key(scope, id))) === 1;
      } catch (error) {
        unavailable(error);
      }
    },
  };
}
