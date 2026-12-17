/**
 * Minimal Voyage AI HTTP client (docs.voyageai.com/reference, checked 2026-12-17). Plain `fetch`
 * keeps the dependency list short; both endpoints are a single POST with a JSON body.
 */
export const VOYAGE_API_URL = 'https://api.voyageai.com/v1';

export class VoyageError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'VoyageError';
    this.status = status;
  }
}

export interface VoyageClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Attempts per request, including the first. Default 5. */
  attempts?: number;
  /** First retry pause; it doubles each time, with jitter, up to 20 s. Default 1 s. */
  retryDelayMs?: number;
}

export type VoyagePost = <T>(path: string, body: object, signal?: AbortSignal) => Promise<T>;

/**
 * Posts JSON and retries what the docs call temporary: 429 (rate limit), 5xx and network failures.
 * Errors name the status only: Voyage echoes inputs in some messages, and inputs are shop data.
 */
export function createVoyageClient(options: VoyageClientOptions): VoyagePost {
  const doFetch = options.fetch ?? fetch;
  const baseUrl = options.baseUrl ?? VOYAGE_API_URL;
  const attempts = options.attempts ?? 5;
  const firstDelay = options.retryDelayMs ?? 1000;
  if (!options.apiKey) throw new VoyageError('VOYAGE_API_KEY is empty');

  return async function post<T>(path: string, body: object, signal?: AbortSignal): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      signal?.throwIfAborted();
      let response: Response;
      try {
        response = await doFetch(`${baseUrl}${path}`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${options.apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
          signal: signal ?? null,
        });
      } catch {
        if (signal?.aborted || attempt >= attempts) {
          throw new VoyageError(`Voyage ${path}: network error`);
        }
        await pause(attempt, firstDelay, signal);
        continue;
      }
      if (response.ok) return (await response.json()) as T;
      await response.body?.cancel();
      const temporary = response.status === 429 || response.status >= 500;
      if (!temporary || attempt >= attempts) {
        throw new VoyageError(`Voyage ${path}: HTTP ${response.status}`, response.status);
      }
      await pause(attempt, firstDelay, signal);
    }
  };
}

function pause(attempt: number, firstDelay: number, signal?: AbortSignal): Promise<void> {
  const base = Math.min(firstDelay * 2 ** (attempt - 1), 20_000);
  const ms = base / 2 + Math.random() * (base / 2);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function done() {
      signal?.removeEventListener('abort', abort);
      resolve();
    }
    function abort() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}
