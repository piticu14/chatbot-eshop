import type { EvalCase } from '@eshop-chat/contracts';

/**
 * Retrieval-only evaluation (B-06): recall@5 of the search index on the dataset, without the agent.
 * Same formula as the shared scorer (score/aggregate.ts): expected items found ÷ min(expected, 5).
 */
export const K = 5;

export interface RecallCase {
  id: string;
  category: EvalCase['category'];
  type: 'product' | 'page';
  expected: string[];
  /** Product keys or page IDs, best first, at most K. */
  retrieved: string[];
}

export interface RecallRow {
  label: string;
  cases: number;
  recall: number;
  hitRate: number;
}

export function caseRecall(c: Pick<RecallCase, 'expected' | 'retrieved'>): number {
  const found = c.expected.filter((e) => c.retrieved.slice(0, K).includes(e)).length;
  return found / Math.min(c.expected.length, K);
}

export function summarise(label: string, cases: RecallCase[]): RecallRow {
  const n = cases.length;
  return {
    label,
    cases: n,
    recall: n ? cases.reduce((s, c) => s + caseRecall(c), 0) / n : 0,
    hitRate: n ? cases.filter((c) => caseRecall(c) > 0).length / n : 0,
  };
}

export interface RetrievalCase {
  case: EvalCase;
  type: 'product' | 'page';
  expected: string[];
}

/** Cases with something to find: expected products, or expected pages (`page:<id>`). */
export function retrievalCases(dataset: EvalCase[], site: string): RetrievalCase[] {
  return dataset.flatMap((c): RetrievalCase[] => {
    if (c.site !== site) return [];
    if (c.expected_products?.length) {
      return [{ case: c, type: 'product', expected: c.expected_products }];
    }
    const pages = (c.expected_sources ?? [])
      .filter((s) => s.startsWith('page:'))
      .map((s) => s.slice('page:'.length));
    return pages.length ? [{ case: c, type: 'page', expected: pages }] : [];
  });
}

/** The constraints a search tool would pass as filters (B-07 `search_products`). */
export function constraintFilters(c: EvalCase) {
  const k = c.constraints ?? {};
  return {
    ...(k.max_price !== undefined ? { maxPrice: k.max_price } : {}),
    ...(k.in_stock ? { inStock: true } : {}),
    ...(k.category ? { category: k.category } : {}),
  };
}

const pct = (x: number) => `${Math.round(x * 100)} %`;

export function renderTable(rows: RecallRow[]): string {
  return [
    '| Setting | Cases | Recall@5 | Hit rate |',
    '|---|---:|---:|---:|',
    ...rows.map((r) => `| ${r.label} | ${r.cases} | ${pct(r.recall)} | ${pct(r.hitRate)} |`),
  ].join('\n');
}

export function renderMisses(cases: RecallCase[]): string {
  const misses = cases.filter((c) => caseRecall(c) < 1);
  if (misses.length === 0) return 'None.';
  return [
    '| Case | Category | Expected | Retrieved (top 5) |',
    '|---|---|---|---|',
    ...misses.map(
      (c) =>
        `| ${c.id} | ${c.category} | ${c.expected.join(', ')} | ${c.retrieved.join(', ') || '–'} |`,
    ),
  ].join('\n');
}
