import { redact } from '@eshop-chat/contracts';
import { errorChain, log } from '@eshop-chat/observability';
import type { Activity, ToolCallRecord } from './answer.ts';
import { hasSearchCondition, LOW_CONFIDENCE } from './routing.ts';
import type { PageInfo, ProductInfo, ShopTools } from './shop-tools.ts';

/**
 * Latency plan A1 (B-08, owner decision 2026-12-17): the API searches the shop for the question as
 * written while it checks the session and stores the question, and the first model request gets the
 * relevant results up front. For most catalogue and policy questions the model can then answer in
 * its first step, without a tool round (about one model call less before the first word).
 *
 * - Only results with a rerank score of at least LOW_CONFIDENCE (0.6) are passed on.
 * - No product search when the question states a price, size or stock condition: those need the
 *   tool's checks against Postgres, so the model calls search_products anyway.
 * - The loop waits at most PREFETCH_WAIT_MS for it; a late or failed search is simply not used.
 */
export const PREFETCH_WAIT_MS = 800;
const PRODUCTS = 5;
const PAGES = 3;

/** A started prefetch: what the shopper is told is happening, and the result. */
export interface Prefetch {
  activity: Activity;
  result: Promise<Prefetched | undefined>;
}

export interface Prefetched {
  products: ProductInfo[];
  pages: PageInfo[];
  /** For `tool_calls`: what ran, redacted. */
  records: ToolCallRecord[];
  durationMs: number;
}

/** Starts the searches; undefined when the site has nothing to search for this question. */
export function startPrefetch(
  tools: ShopTools,
  question: string,
  signal: AbortSignal,
): Prefetch | undefined {
  const started = performance.now();
  const records: ToolCallRecord[] = [];
  const query = question.trim().slice(0, 300);
  const timed = async <T>(tool: string, run: () => Promise<T>): Promise<T | undefined> => {
    const at = performance.now();
    try {
      const result = await run();
      records.push({ tool, arguments: { query: redact(query) }, status: 'ok', durationMs: ms(at) });
      return result;
    } catch (error) {
      if (!signal.aborted) {
        log.error('Prefetch failed', {
          tool,
          error: errorChain(error),
          message: error instanceof Error ? error.message : String(error),
        });
      }
      records.push({
        tool,
        arguments: { query: redact(query) },
        status: 'error',
        durationMs: ms(at),
      });
      return undefined;
    }
  };
  const can = (c: 'products' | 'pages') => tools.capabilities.includes(c);
  const wantProducts = can('products') && !hasSearchCondition(question);
  if (!wantProducts && !can('pages')) return undefined;

  const result = Promise.all([
    wantProducts
      ? timed('prefetch:search_products', () => tools.searchProducts({ query }, signal))
      : undefined,
    can('pages')
      ? timed('prefetch:search_pages', () => tools.searchPages(query, signal))
      : undefined,
  ]).then(([found, pages]) => {
    const relevant = <T extends { relevance?: number | undefined }>(items: T[], max: number) =>
      items.filter((i) => (i.relevance ?? 0) >= LOW_CONFIDENCE).slice(0, max);
    return {
      products: relevant(found?.matches ?? [], PRODUCTS),
      pages: relevant(pages ?? [], PAGES),
      records,
      durationMs: ms(started),
    };
  });
  return { activity: wantProducts ? 'searching_products' : 'searching_pages', result };
}

/** Resolves with the prefetch if it finishes within `waitMs`, otherwise with undefined. */
export async function awaitPrefetch(
  prefetch: Promise<Prefetched | undefined> | undefined,
  waitMs = PREFETCH_WAIT_MS,
): Promise<Prefetched | undefined> {
  if (!prefetch) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), waitMs);
  });
  try {
    return await Promise.race([prefetch.catch(() => undefined), late]);
  } finally {
    clearTimeout(timer);
  }
}

const ms = (since: number) => Math.round(performance.now() - since);
