import type { ChatEvents } from './types.ts';

type Handler<K extends keyof ChatEvents> = (data: ChatEvents[K]) => void;

export class Emitter {
  readonly #handlers = new Map<keyof ChatEvents, Set<Handler<never>>>();
  readonly #watchers = new Set<() => void>();

  on<K extends keyof ChatEvents>(event: K, handler: Handler<K>): () => void {
    const handlers = this.#handlers.get(event) ?? new Set();
    this.#handlers.set(event, handlers.add(handler as Handler<never>));
    this.#notify();
    return () => {
      handlers.delete(handler as Handler<never>);
      this.#notify();
    };
  }

  has(event: keyof ChatEvents): boolean {
    return (this.#handlers.get(event)?.size ?? 0) > 0;
  }

  emit<K extends keyof ChatEvents>(event: K, data: ChatEvents[K]): void {
    for (const handler of this.#handlers.get(event) ?? []) {
      try {
        (handler as Handler<K>)(data);
      } catch (error) {
        // A mistake in the shop's code must not break the chat.
        console.error('EshopChat: an event handler failed', error);
      }
    }
  }

  /** Called when handlers are added or removed: "Add to cart" shows only if someone listens. */
  subscribe(watcher: () => void): () => void {
    this.#watchers.add(watcher);
    return () => this.#watchers.delete(watcher);
  }

  #notify(): void {
    for (const watcher of this.#watchers) watcher();
  }
}
