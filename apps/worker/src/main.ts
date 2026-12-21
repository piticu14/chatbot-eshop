import { createSafeFetch } from '@eshop-chat/connectors';
import { connectDatabase, createSecretBox } from '@eshop-chat/db';
import { connectAuthDatabase } from '@eshop-chat/db/auth';
import { createSmtpMailer } from '@eshop-chat/mail';
import { configureLogs } from '@eshop-chat/observability';
import { retrievalFromEnv } from '@eshop-chat/retrieval';
import { Redis } from 'ioredis';
import { sendBudgetAlerts } from './budget-mail.ts';
import { loadConfig } from './config.ts';
import { createHostLimiter } from './host-limiter.ts';
import { indexSite } from './indexing.ts';
import { log, logError } from './log.ts';
import { runRetention } from './retention.ts';
import { syncSource } from './sync.ts';
import { startWorker } from './worker.ts';

configureLogs({ service: 'worker' });
const config = loadConfig(process.env);
const secrets = createSecretBox(config.SECRETS_ENCRYPTION_KEY);
const database = await connectDatabase({ url: config.DATABASE_URL });
const retrieval = retrievalFromEnv(config);
if (await retrieval.index.ensureCollection()) {
  log.info('created search collection', { collection: retrieval.index.collection });
}
if (retrieval.fake) log.warn('VOYAGE_API_KEY is empty: indexing with the fake embedder');
// BullMQ waits on blocking commands, so they must not be limited to a number of retries.
const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
redis.on('error', (error) => logError('Redis connection', error));

const authDatabase = config.DATABASE_AUTH_URL
  ? await connectAuthDatabase({ url: config.DATABASE_AUTH_URL, maxConnections: 2 })
  : undefined;
const mailer = authDatabase
  ? createSmtpMailer({ url: config.SMTP_URL, from: config.MAIL_FROM })
  : undefined;
if (!authDatabase) log.warn('No DATABASE_AUTH_URL: budget warnings are not e-mailed to merchants');

const shutdown = new AbortController();
const deps = {
  database,
  secrets,
  fetch: createSafeFetch({ allowPrivateHosts: config.SYNC_ALLOW_PRIVATE_HOSTS }),
  waitForHost: createHostLimiter(redis, shutdown.signal),
};
const worker = await startWorker({
  redis,
  database,
  sync: (request) => syncSource(deps, request),
  index: (request) => indexSite({ database, index: retrieval.index }, request),
  concurrency: config.SYNC_CONCURRENCY,
  indexConcurrency: config.INDEX_CONCURRENCY,
  scanEveryMs: config.SCAN_EVERY_MS,
  shutdown,
  sendAlerts:
    authDatabase && mailer
      ? () =>
          sendBudgetAlerts({
            database,
            authDatabase,
            mailer,
            dashboardUrl: config.BETTER_AUTH_URL,
          })
      : undefined,
  retention: () => runRetention({ database, authDatabase, index: retrieval.index }),
});
log.info('worker started');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await worker.close();
    await database.close();
    await authDatabase?.close();
    mailer?.close();
    redis.disconnect();
    log.info('worker stopped');
  });
}
