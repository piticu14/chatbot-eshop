import { createAnthropicClient, createClaudeModel, createFakeModel } from '@eshop-chat/agent';
import { createOrderLookup, createSafeFetch } from '@eshop-chat/connectors';
import { connectDatabase, createSecretBox } from '@eshop-chat/db';
import { connectAuthDatabase } from '@eshop-chat/db/auth';
import { createSmtpMailer } from '@eshop-chat/mail';
import { configureLogs, log } from '@eshop-chat/observability';
import { createLangfuseProcessor, startTracing } from '@eshop-chat/observability/setup';
import { retrievalFromEnv } from '@eshop-chat/retrieval';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { createGlobalSpend } from './budget.ts';
import { createTurnstileVerifier } from './challenge.ts';
import { loadConfig } from './config.ts';
import { logError } from './errors.ts';
import { createMerchantAuth } from './merchant/auth.ts';
import { createRateLimiter } from './rate-limit.ts';
import { connectRedis } from './redis.ts';
import { createVisitorTokens } from './visitor-token.ts';

configureLogs({ service: 'api' });
const config = loadConfig(process.env);
// Traces go to Langfuse only with keys (B-11); without them every span is a no-op.
const tracing =
  config.LANGFUSE_PUBLIC_KEY && config.LANGFUSE_SECRET_KEY
    ? startTracing([
        createLangfuseProcessor({
          publicKey: config.LANGFUSE_PUBLIC_KEY,
          secretKey: config.LANGFUSE_SECRET_KEY,
          baseUrl: config.LANGFUSE_BASE_URL,
          environment: config.LANGFUSE_ENVIRONMENT,
        }),
      ])
    : undefined;
const tokens = await createVisitorTokens({
  privateKey: config.JWT_PRIVATE_KEY,
  publicKey: config.JWT_PUBLIC_KEY,
});
const database = await connectDatabase({ url: config.DATABASE_URL });
const redis = await connectRedis(config.REDIS_URL);

const secrets = createSecretBox(config.SECRETS_ENCRYPTION_KEY);
// Merchant dashboard (B-12): only with its own database user and session secret.
const authDatabase =
  config.DATABASE_AUTH_URL && config.BETTER_AUTH_SECRET
    ? await connectAuthDatabase({ url: config.DATABASE_AUTH_URL })
    : undefined;
const mailer = authDatabase
  ? createSmtpMailer({ url: config.SMTP_URL, from: config.MAIL_FROM })
  : undefined;
const merchant =
  authDatabase && mailer && config.BETTER_AUTH_SECRET
    ? {
        auth: createMerchantAuth({
          secret: config.BETTER_AUTH_SECRET,
          baseUrl: config.BETTER_AUTH_URL,
          authDatabase,
          database,
          mailer,
          rateLimitFactor: config.AUTH_RATE_LIMIT_FACTOR,
        }),
        authDatabase,
        secrets,
        config,
        turnstile: !!config.TURNSTILE_SITE_KEY,
      }
    : undefined;

const claude = config.ANSWER_MODEL === 'claude';
const retrieval = claude ? retrievalFromEnv(process.env) : undefined;
if (retrieval?.fake)
  log.warn('Search uses the fake embedder: answers will be poor (no VOYAGE_API_KEY)');
const app = createApp({
  config,
  database,
  rateLimiter: createRateLimiter(redis),
  tokens,
  model: claude
    ? createClaudeModel({
        client: createAnthropicClient(config.ANTHROPIC_API_KEY ?? ''),
        models: { fast: config.ANTHROPIC_FAST_MODEL, strong: config.ANTHROPIC_MODEL },
        effort: config.ANTHROPIC_EFFORT,
        inferenceGeo: config.ANTHROPIC_INFERENCE_GEO,
        maxCostUsd: config.ANSWER_MAX_COST_USD,
      })
    : createFakeModel({ delayMs: 60, shopUrl: config.FAKE_SHOP_URL }),
  searchIndex: retrieval?.index,
  challenge:
    config.TURNSTILE_SITE_KEY && config.TURNSTILE_SECRET_KEY
      ? {
          siteKey: config.TURNSTILE_SITE_KEY,
          verifier: createTurnstileVerifier(config.TURNSTILE_SECRET_KEY),
        }
      : undefined,
  globalSpend: config.GLOBAL_DAILY_COST_LIMIT_USD ? createGlobalSpend(redis) : undefined,
  merchant,
  orders: {
    secrets,
    lookup: createOrderLookup({
      fetch: createSafeFetch({ allowPrivateHosts: config.ORDER_LOOKUP_ALLOW_PRIVATE_HOSTS }),
    }),
  },
});
if (!config.TURNSTILE_SITE_KEY) {
  log.warn('No Turnstile keys: IPs over the challenge thresholds get 429 instead');
}
const server = serve(
  { fetch: app.fetch, hostname: config.API_HOST, port: config.API_PORT },
  (info) =>
    log.info('api listening', {
      url: `http://${info.address}:${info.port}`,
      answers: claude ? 'claude' : 'fake',
      traces: tracing ? config.LANGFUSE_BASE_URL : 'off',
      traceBodySampleRate: config.TRACE_BODY_SAMPLE_RATE,
      merchantDashboard: merchant ? config.BETTER_AUTH_URL : 'off',
    }),
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  // Stops new requests and lets running answers finish before the connections close.
  process.once(signal, () => {
    server.close(async (error) => {
      await database.close();
      await authDatabase?.close();
      mailer?.close();
      redis.disconnect();
      // Sends the spans still buffered for Langfuse.
      await tracing?.shutdown().catch((e: unknown) => logError('Trace flush failed', e));
      if (error) logError('Shutdown failed', error);
      process.exit(error ? 1 : 0);
    });
  });
}
