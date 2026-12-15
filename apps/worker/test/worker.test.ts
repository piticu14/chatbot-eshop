import { expect, it } from 'vitest';
import { startWorker } from '../src/worker.ts';

it('stops cleanly', async () => {
  const worker = startWorker();
  worker.stop();
  await expect(worker.stopped).resolves.toBeUndefined();
});
