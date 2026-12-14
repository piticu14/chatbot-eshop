import type { EvalCase } from '@eshop-chat/contracts';
import { RETRIEVAL } from './settings.ts';

/**
 * Score-threshold tuning for the retrieval node (guide A-04 "tuned score threshold").
 *
 * The node reranks the merged candidates of both knowledge bases with rerank-2.5-lite and keeps
 * the best `topK` at or above the threshold. Each knowledge base already reranks its own
 * candidates with the same model and query, so the per-base `retrieve` scores are the scores the
 * node sees: merging them, sorting and cutting reproduces the node offline, for any threshold.
 */
export interface ScoredChunk {
  /** Product key, or `page:<id>` for a page section (the dataset's `expected_*` vocabulary). */
  key: string;
  score: number;
}

export interface RecordedCase {
  id: string;
  category: EvalCase['category'];
  query: string;
  expected: string[];
  chunks: ScoredChunk[];
}

export interface ThresholdRow {
  threshold: number;
  /** Positive cases with at least one expected item in the kept chunks. */
  hitRate: number;
  /** Mean share of expected items kept (denominator capped at topK). */
  recall: number;
  /** Mean number of chunks kept for cases that expect nothing (unanswerable, off-topic, injection). */
  noise: number;
  /** Mean number of chunks kept for positive cases. */
  context: number;
}

/** Cases the tuning uses: demo shop, single turn (follow-ups depend on the rewrite step). */
export function tuningCases(cases: EvalCase[]): EvalCase[] {
  return cases.filter(
    (c) =>
      c.site === 'demo' &&
      !c.history?.length &&
      c.category !== 'order_verified' &&
      c.category !== 'cross_tenant',
  );
}

export function expectedKeys(c: EvalCase): string[] {
  return [...(c.expected_products ?? []), ...(c.expected_sources ?? [])];
}

/** What the node keeps: merged, best first, at or above the threshold, at most topK. */
export function kept(
  chunks: ScoredChunk[],
  threshold: number,
  topK = RETRIEVAL.topK,
): ScoredChunk[] {
  return [...chunks]
    .sort((a, b) => b.score - a.score)
    .filter((c) => c.score >= threshold)
    .slice(0, topK);
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export function analyse(
  cases: RecordedCase[],
  thresholds: number[],
  topK = RETRIEVAL.topK,
): ThresholdRow[] {
  const positive = cases.filter((c) => c.expected.length > 0);
  const negative = cases.filter((c) => c.expected.length === 0);
  return thresholds.map((threshold) => {
    const hits = positive.map((c) => {
      const keys = new Set(kept(c.chunks, threshold, topK).map((k) => k.key));
      const found = c.expected.filter((e) => keys.has(e)).length;
      return { any: found > 0, recall: found / Math.min(c.expected.length, topK) };
    });
    return {
      threshold,
      hitRate: mean(hits.map((h) => (h.any ? 1 : 0))),
      recall: mean(hits.map((h) => h.recall)),
      noise: mean(negative.map((c) => kept(c.chunks, threshold, topK).length)),
      context: mean(positive.map((c) => kept(c.chunks, threshold, topK).length)),
    };
  });
}

/**
 * Highest threshold that loses no hit and no recall against "no threshold", minus `margin` so
 * that a slightly different phrasing of a known question does not fall below it.
 */
export function suggestThreshold(rows: ThresholdRow[], margin = 0.05): number {
  const base = rows.find((r) => r.threshold === 0);
  if (!base) throw new Error('rows must include threshold 0');
  const eps = 1e-9;
  const safe = rows.filter((r) => r.hitRate >= base.hitRate - eps && r.recall >= base.recall - eps);
  const best = Math.max(...safe.map((r) => r.threshold));
  return Math.max(0, Math.round((best - margin) * 100) / 100);
}

/** Positive cases whose expected items the node would drop at this threshold (for the report). */
export function losses(cases: RecordedCase[], threshold: number, topK = RETRIEVAL.topK) {
  return cases
    .filter((c) => c.expected.length > 0)
    .map((c) => {
      const keys = new Set(kept(c.chunks, threshold, topK).map((k) => k.key));
      return { id: c.id, missing: c.expected.filter((e) => !keys.has(e)) };
    })
    .filter((c) => c.missing.length > 0);
}
