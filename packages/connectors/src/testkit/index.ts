import { CanonicalPageSchema, CanonicalProductSchema } from '@eshop-chat/contracts';
import { describe, expect, it } from 'vitest';
import type { Connector, SyncContext, SyncIssue, SyncResult } from '../connector.ts';
import { connectorIds, getConnector } from '../registry.ts';
import { FetchError, type SafeFetch } from '../safe-fetch.ts';

/** Recorded answers of a shop, by address. A missing address answers 404. */
export interface Recorded {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  /** The address after redirects. */
  url?: string;
}
export type Recording = Record<string, Recorded>;

export function replay(recording: Recording, calls: string[] = []): SafeFetch {
  return async (address, request) => {
    request.signal?.throwIfAborted();
    const url = new URL(address).href;
    calls.push(url);
    const recorded = recording[url] ?? { status: 404 };
    const etag = recorded.headers?.etag;
    const notModified = etag !== undefined && request.headers?.['if-none-match'] === etag;
    const bytes =
      typeof recorded.body === 'string' ? new TextEncoder().encode(recorded.body) : recorded.body;
    return {
      status: notModified ? 304 : (recorded.status ?? 200),
      headers: recorded.headers ?? {},
      url: recorded.url ?? url,
      body: (async function* () {
        if (bytes && !notModified) yield bytes;
      })(),
      discard: () => {},
    };
  };
}

export function testContext<C>(
  config: C,
  fetch: SafeFetch,
  extra: Partial<SyncContext<C>> = {},
): SyncContext<C> & { issues: SyncIssue[] } {
  const issues: SyncIssue[] = [];
  return {
    config,
    language: 'cs',
    now: new Date('2026-12-15T10:00:00Z'),
    fetch,
    waitForHost: async () => {},
    onIssue: (issue) => void issues.push(issue),
    signal: new AbortController().signal,
    issues,
    ...extra,
  };
}

export async function collect<T>(result: SyncResult<T>): Promise<T[]> {
  const items: T[] = [];
  if (!result.unchanged) for await (const item of result.items) items.push(item);
  return items;
}

const METHODS = [
  ['catalog', 'syncCatalog', CanonicalProductSchema],
  ['content', 'syncContent', CanonicalPageSchema],
] as const;

/** The rules every adapter must follow. Each adapter calls this in its own test file. */
export function testConnector<C>(
  connector: Connector<C>,
  fixture: {
    config: unknown;
    recording: Recording;
    /** Adapters that receive items instead of fetching them. */
    receivesItems?: { item: unknown; kind: 'catalog' | 'content' }[];
  },
): void {
  const { manifest } = connector;
  describe(`connector contract: ${manifest.id}`, () => {
    const config = () => manifest.configSchema.parse(fixture.config);

    it('is registered under its ID', () => {
      expect(getConnector(manifest.id)).toBe(connector);
      expect(new Set(connectorIds).size).toBe(connectorIds.length);
      expect(manifest.id).toMatch(/^[a-z][a-z0-9-]*$/);
    });

    it('rejects unknown settings', () => {
      expect(
        manifest.configSchema.safeParse({ ...Object(fixture.config), surprise: 1 }).success,
      ).toBe(false);
    });

    it('does not fetch what it does not declare', () => {
      for (const [capability, method] of METHODS) {
        if (connector[method]) expect(manifest.capabilities).toContain(capability);
      }
    });

    for (const { item, kind } of fixture.receivesItems ?? []) {
      it(`turns a received ${kind} item into a valid canonical item`, () => {
        const schema = METHODS.find(([capability]) => capability === kind)?.[2];
        expect(manifest.capabilities).toContain(kind);
        expect(schema?.safeParse(item).error).toBeUndefined();
      });
    }

    for (const [, method, schema] of METHODS) {
      if (!connector[method]) continue;
      const run = async (fetch: SafeFetch, extra: Partial<SyncContext<C>> = {}) => {
        const context = testContext(config(), fetch, extra);
        const result = (await connector[method]?.(context)) as SyncResult<{
          externalId: string;
          contentHash: string;
        }>;
        return { items: await collect(result), result, issues: context.issues };
      };

      it(`${method}: yields valid canonical items with unique IDs`, async () => {
        const { items, issues } = await run(replay(fixture.recording));
        expect(items.length).toBeGreaterThan(0);
        for (const item of items) expect(schema.safeParse(item).error).toBeUndefined();
        expect(new Set(items.map((i) => i.externalId)).size).toBe(items.length);
        expect(issues).toEqual([]);
      });

      it(`${method}: gives the same IDs and hashes for the same data at another time`, async () => {
        const hashes = async (now: string) =>
          (await run(replay(fixture.recording), { now: new Date(now) })).items.map((i) => [
            i.externalId,
            i.contentHash,
          ]);
        expect(await hashes('2027-01-01T00:00:00Z')).toEqual(await hashes('2026-12-15T10:00:00Z'));
      });

      it(`${method}: fails when the shop is down, instead of looking empty`, async () => {
        const down: SafeFetch = async () => {
          throw new FetchError('unreachable', 'down');
        };
        await expect(run(down)).rejects.toThrow();
        const broken = Object.fromEntries(
          Object.keys(fixture.recording).map((url) => [url, { status: 503 }]),
        );
        await expect(run(replay(broken))).rejects.toThrow();
      });

      it(`${method}: stops when asked to`, async () => {
        const signal = AbortSignal.abort(new Error('stopped'));
        await expect(run(replay(fixture.recording), { signal })).rejects.toThrow('stopped');
      });
    }
  });
}
