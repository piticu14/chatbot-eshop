import type { Database } from '@eshop-chat/db';
import { type Job, Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { logError } from './log.ts';
import type { SyncRequest, SyncSummary } from './sync.ts';

/**
 * Two queues: `scan` looks once a minute for due sources, `sync` runs them. The plan lives in
 * Postgres (`next_sync_at`), so losing Redis loses nothing.
 */
const ATTEMPTS = 3;
const SCAN_LIMIT = 500;

interface SyncJob {
  tenantId: string;
  sourceId: string;
}

export interface WorkerOptions {
  redis: Redis;
  database: Pick<Database, 'listDueSources'>;
  sync: (request: SyncRequest) => Promise<SyncSummary | undefined>;
  concurrency: number;
  /** Aborted by `close()`, so a long crawl does not delay a restart. */
  shutdown: AbortController;
  scanEveryMs?: number;
  retryDelayMs?: number;
  prefix?: string;
}

export async function startWorker(options: WorkerOptions) {
  const { database, sync, shutdown } = options;
  const common = { connection: options.redis, prefix: options.prefix ?? 'jobs' };
  const scans = new Queue('scan', common);
  const syncs = new Queue<SyncJob>('sync', common);

  const scan = async () => {
    const due = await database.listDueSources(SCAN_LIMIT);
    await syncs.addBulk(
      due.map((data) => ({
        name: 'sync',
        data,
        opts: {
          // A source that is waiting, running or about to be retried is not queued twice.
          jobId: data.sourceId,
          attempts: ATTEMPTS,
          backoff: { type: 'exponential', delay: options.retryDelayMs ?? 60_000 },
          removeOnComplete: true,
          removeOnFail: true,
        },
      })),
    );
  };
  const runSync = async (job: Job<SyncJob>) => {
    const summary = await sync({
      ...job.data,
      signal: shutdown.signal,
      isLastAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
    });
    if (summary) console.log(`sync ${job.data.sourceId}: ${JSON.stringify(summary)}`);
  };

  const workers = [
    new Worker('scan', scan, common),
    new Worker<SyncJob>('sync', runSync, {
      ...common,
      concurrency: options.concurrency,
      lockDuration: 120_000,
    }),
  ];
  for (const worker of workers) {
    worker.on('error', (error) => logError(`Worker ${worker.name}`, error));
    worker.on('failed', (job, error) =>
      logError(`Job ${worker.name} ${job?.id ?? ''} (attempt ${job?.attemptsMade ?? '?'})`, error),
    );
  }
  for (const queue of [scans, syncs]) queue.on('error', (e) => logError(`Queue ${queue.name}`, e));
  await scans.upsertJobScheduler(
    'scan-due-sources',
    { every: options.scanEveryMs ?? 60_000 },
    { name: 'scan', opts: { removeOnComplete: true, removeOnFail: 10 } },
  );

  return {
    async close() {
      shutdown.abort(new Error('The worker is shutting down'));
      await Promise.all(workers.map((w) => w.close()));
      await Promise.all([scans.close(), syncs.close()]);
    },
  };
}
