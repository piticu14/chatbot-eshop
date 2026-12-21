import type { Database } from '@eshop-chat/db';
import { withLogContext } from '@eshop-chat/observability';
import { type Job, Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { IndexRequest, IndexSummary } from './indexing.ts';
import { log, logError } from './log.ts';
import type { SyncRequest, SyncSummary } from './sync.ts';

/**
 * Three queues: `scan` looks once a minute for due sources and for sites with items waiting for the
 * search index, and sends budget e-mails; `sync` and `index` do the work; `maintenance` runs the
 * nightly deletion job. The plan lives in Postgres (`next_sync_at`, `indexed_at`, retention dates),
 * so losing Redis loses nothing.
 */
const ATTEMPTS = 3;
const SCAN_LIMIT = 500;

interface SyncJob {
  tenantId: string;
  sourceId: string;
}

interface IndexJob {
  tenantId: string;
  siteId: string;
}

export interface WorkerOptions {
  redis: Redis;
  database: Pick<Database, 'listDueSources' | 'listUnindexedSites'>;
  sync: (request: SyncRequest) => Promise<SyncSummary | undefined>;
  index: (request: IndexRequest) => Promise<IndexSummary>;
  concurrency: number;
  indexConcurrency?: number;
  /** Aborted by `close()`, so a long crawl does not delay a restart. */
  shutdown: AbortController;
  scanEveryMs?: number;
  retryDelayMs?: number;
  prefix?: string;
  /** The budget e-mail outbox (B-12), run with each scan. A failure never stops the scan. */
  sendAlerts?: (() => Promise<unknown>) | undefined;
  /** The daily deletion job (ADR 0014). */
  retention?: (() => Promise<unknown>) | undefined;
  /** Cron pattern in UTC; default once a night. */
  retentionPattern?: string;
}

export async function startWorker(options: WorkerOptions) {
  const { database, sync, index, shutdown } = options;
  const common = { connection: options.redis, prefix: options.prefix ?? 'jobs' };
  const scans = new Queue('scan', common);
  const syncs = new Queue<SyncJob>('sync', common);
  const indexes = new Queue<IndexJob>('index', common);
  const maintenance = new Queue('maintenance', common);
  const retry = {
    attempts: ATTEMPTS,
    backoff: { type: 'exponential', delay: options.retryDelayMs ?? 60_000 },
    removeOnComplete: true,
    removeOnFail: true,
  } as const;

  const scan = async () => {
    await options.sendAlerts?.().catch((error: unknown) => logError('Budget e-mails', error));
    const due = await database.listDueSources(SCAN_LIMIT);
    await syncs.addBulk(
      due.map((data) => ({
        name: 'sync',
        data,
        opts: {
          // A source that is waiting, running or about to be retried is not queued twice.
          jobId: data.sourceId,
          ...retry,
        },
      })),
    );
    // Push API writes and finished syncs leave `indexed_at` NULL; they are indexed within a minute.
    const waiting = await database.listUnindexedSites(SCAN_LIMIT);
    await indexes.addBulk(
      waiting.map((data) => ({
        name: 'index',
        data,
        opts: { jobId: `index-${data.siteId}`, ...retry },
      })),
    );
  };
  // Every line a job logs carries its job ID and tenant (B-11).
  const runSync = (job: Job<SyncJob>) =>
    withLogContext({ jobId: `sync:${job.id}`, tenantId: job.data.tenantId }, async () => {
      const summary = await sync({
        ...job.data,
        signal: shutdown.signal,
        isLastAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
      });
      if (summary) log.info('sync finished', { sourceId: job.data.sourceId, ...summary });
    });
  const runIndex = (job: Job<IndexJob>) =>
    withLogContext(
      { jobId: `index:${job.id}`, tenantId: job.data.tenantId, siteId: job.data.siteId },
      async () => {
        const summary = await index({ ...job.data, signal: shutdown.signal });
        if (summary.indexed + summary.removed > 0) log.info('index finished', { ...summary });
      },
    );

  const runRetention = () =>
    withLogContext({ jobId: 'retention' }, async () => {
      const summary = await options.retention?.();
      log.info('retention finished', { ...(summary as object) });
    });

  const workers = [
    new Worker('scan', scan, common),
    new Worker('maintenance', runRetention, { ...common, lockDuration: 600_000 }),
    new Worker<SyncJob>('sync', runSync, {
      ...common,
      concurrency: options.concurrency,
      lockDuration: 120_000,
    }),
    new Worker<IndexJob>('index', runIndex, {
      ...common,
      concurrency: options.indexConcurrency ?? 2,
      lockDuration: 120_000,
    }),
  ];
  for (const worker of workers) {
    worker.on('error', (error) => logError(`Worker ${worker.name}`, error));
    worker.on('failed', (job, error) =>
      logError(`Job ${worker.name} ${job?.id ?? ''} (attempt ${job?.attemptsMade ?? '?'})`, error),
    );
  }
  for (const queue of [scans, syncs, indexes, maintenance])
    queue.on('error', (e) => logError(`Queue ${queue.name}`, e));
  await scans.upsertJobScheduler(
    'scan-due-sources',
    { every: options.scanEveryMs ?? 60_000 },
    { name: 'scan', opts: { removeOnComplete: true, removeOnFail: 10 } },
  );
  if (options.retention) {
    // One job for all worker processes; the next night retries anything that failed.
    await maintenance.upsertJobScheduler(
      'retention-daily',
      { pattern: options.retentionPattern ?? '30 2 * * *', tz: 'UTC' },
      { name: 'retention', opts: { removeOnComplete: true, removeOnFail: 10 } },
    );
  } else {
    await maintenance.removeJobScheduler('retention-daily');
  }

  return {
    async close() {
      shutdown.abort(new Error('The worker is shutting down'));
      await Promise.all(workers.map((w) => w.close()));
      await Promise.all([scans.close(), syncs.close(), indexes.close(), maintenance.close()]);
    },
  };
}
