import { Redis } from 'ioredis';
import { logError } from './errors.ts';

/** Fails fast instead of queueing: a request must not hang while Redis is away. Reconnects itself. */
export async function connectRedis(url: string): Promise<Redis> {
  const redis = new Redis(url, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    commandTimeout: 1000,
  });
  redis.on('error', (error) => logError('Redis connection', error));
  await redis.connect();
  return redis;
}
