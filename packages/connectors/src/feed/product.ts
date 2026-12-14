import { createHash } from 'node:crypto';
import { type CanonicalProduct, CanonicalProductSchema } from '@eshop-chat/contracts';
import type { FeedIssue } from './types.ts';

/** JSON with object keys sorted recursively, so equal data always gives the same string. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** sha256 over the normalised product without `updatedAt` and `contentHash`. */
export function productContentHash(p: Record<string, unknown>): string {
  const { updatedAt: _u, contentHash: _h, ...rest } = p;
  return `sha256:${createHash('sha256').update(stableStringify(rest)).digest('hex')}`;
}

/** Removes keys whose value is undefined, empty string, empty array or empty object. */
export function compact<T extends Record<string, unknown>>(o: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined || v === '') continue;
    if (Array.isArray(v) && v.length === 0) continue;
    if (v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) {
      continue;
    }
    out[k] = v;
  }
  return out as Partial<T>;
}

/**
 * Parses a price like "1290", "1290,50", "1 290.50", "15.00 CZK".
 * Returns undefined for anything that is not a non-negative number.
 */
export function parsePrice(
  raw: string | undefined,
): { amount: number; currency?: string } | undefined {
  if (raw === undefined) return undefined;
  const m = /^\s*([0-9][0-9\s ]*(?:[.,][0-9]+)?)\s*([A-Za-z]{3})?\s*$/.exec(raw);
  if (!m?.[1]) return undefined;
  const amount = Number(m[1].replace(/[\s ]/g, '').replace(',', '.'));
  if (!Number.isFinite(amount)) return undefined;
  return m[2] ? { amount, currency: m[2].toUpperCase() } : { amount };
}

/**
 * Adds language, updatedAt and contentHash, then validates. Returns the product, or an issue
 * describing why the item was skipped.
 */
export function finalizeProduct(
  draft: Record<string, unknown>,
  meta: { language: string; updatedAt: string },
  position: number,
): CanonicalProduct | FeedIssue {
  const base = compact({ ...draft, language: meta.language });
  const withHash = { ...base, updatedAt: meta.updatedAt, contentHash: productContentHash(base) };
  const r = CanonicalProductSchema.safeParse(withHash);
  if (r.success) return r.data;
  const itemId = typeof draft.externalId === 'string' ? draft.externalId : undefined;
  return {
    code: 'invalid_item',
    message: r.error.issues.map((i) => `${i.path.join('.') || '(item)'}: ${i.message}`).join('; '),
    ...(itemId !== undefined ? { itemId } : {}),
    position,
  };
}

export function isIssue(x: CanonicalProduct | FeedIssue): x is FeedIssue {
  return 'code' in x && 'message' in x && !('contentHash' in x);
}
