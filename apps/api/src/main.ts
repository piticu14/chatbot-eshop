import { createFakeModel } from '@eshop-chat/agent';
import { connectDatabase } from '@eshop-chat/db';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createRateLimiter } from './rate-limit.ts';
import { connectRedis } from './redis.ts';
import { createVisitorTokens } from './visitor-token.ts';

const config = loadConfig(process.env);
const tokens = await createVisitorTokens({
  privateKey: config.JWT_PRIVATE_KEY,
  publicKey: config.JWT_PUBLIC_KEY,
});
const database = await connectDatabase({ url: config.DATABASE_URL });
const redis = await connectRedis(config.REDIS_URL);

const app = createApp({
  config,
  database,
  rateLimiter: createRateLimiter(redis),
  tokens,
  model: createFakeModel({ delayMs: 60, shopUrl: config.FAKE_SHOP_URL }),
});
const server = serve(
  { fetch: app.fetch, hostname: config.API_HOST, port: config.API_PORT },
  (info) => console.log(`api listening on http://${info.address}:${info.port} (fake answers)`),
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  // Stops new requests and lets running answers finish before the connections close.
  process.once(signal, () => {
    server.close(async (error) => {
      await database.close();
      redis.disconnect();
      if (error) console.error(error);
      process.exit(error ? 1 : 0);
    });
  });
}
