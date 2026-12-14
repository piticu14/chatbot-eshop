import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import type { CanonicalProduct } from '@eshop-chat/contracts';
import type { FeedIssue, FeedParseOptions } from '../src/index.ts';

export const FIXTURES = join(import.meta.dirname, 'fixtures', 'feed');
export const REPO_ROOT = join(import.meta.dirname, '..', '..', '..');

export const fixture = (name: string) => createReadStream(join(FIXTURES, name));

/** Splits text into tiny chunks to exercise chunk boundaries (incl. inside multi-byte chars). */
export function* chunked(text: string | Uint8Array, size = 7): Generator<Uint8Array> {
  const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}

export function options(extra: Partial<FeedParseOptions> = {}) {
  const issues: FeedIssue[] = [];
  const opts: FeedParseOptions = {
    language: 'cs',
    updatedAt: '2026-12-14T08:00:00Z',
    onIssue: (i) => issues.push(i),
    ...extra,
  };
  return { opts, issues };
}

export async function collect(gen: AsyncIterable<CanonicalProduct>): Promise<CanonicalProduct[]> {
  const out: CanonicalProduct[] = [];
  for await (const p of gen) out.push(p);
  return out;
}

/** Collects until the generator throws; returns products and the error. */
export async function collectUntilError(gen: AsyncIterable<CanonicalProduct>) {
  const products: CanonicalProduct[] = [];
  try {
    for await (const p of gen) products.push(p);
  } catch (error) {
    return { products, error };
  }
  return { products, error: undefined };
}

export const byId = (ps: CanonicalProduct[], id: string) => {
  const p = ps.find((x) => x.externalId === id);
  if (!p) throw new Error(`no product ${id}`);
  return p;
};
