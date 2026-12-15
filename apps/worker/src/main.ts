import { startWorker } from './worker.ts';

const worker = startWorker();
console.log('worker started (no queues yet)');

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => worker.stop());

await worker.stopped;
console.log('worker stopped');
