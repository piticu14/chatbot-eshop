export interface Worker {
  stop(): void;
  readonly stopped: Promise<void>;
}

/** Keeps the process alive until stopped. The BullMQ queues attach here in B-05. */
export function startWorker(): Worker {
  const keepAlive = setInterval(() => {}, 60_000);
  let resolveStopped = () => {};
  const stopped = new Promise<void>((resolve) => {
    resolveStopped = resolve;
  });
  return {
    stop() {
      clearInterval(keepAlive);
      resolveStopped();
    },
    stopped,
  };
}
