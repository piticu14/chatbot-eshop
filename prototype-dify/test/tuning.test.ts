import type { EvalCase } from '@eshop-chat/contracts';
import { describe, expect, it } from 'vitest';
import {
  analyse,
  expectedKeys,
  kept,
  losses,
  type RecordedCase,
  suggestThreshold,
  tuningCases,
} from '../src/chatflow/tuning.ts';
import { loadDataset } from '../src/env.ts';

const rc = (id: string, expected: string[], chunks: [string, number][]): RecordedCase => ({
  id,
  category: expected.length ? 'product_search' : 'unanswerable',
  query: id,
  expected,
  chunks: chunks.map(([key, score]) => ({ key, score })),
});

const cases = [
  rc(
    'a',
    ['P1'],
    [
      ['P1', 0.8],
      ['P2', 0.4],
      ['page:faq', 0.2],
    ],
  ),
  rc(
    'b',
    ['page:shipping'],
    [
      ['page:shipping', 0.35],
      ['P3', 0.3],
    ],
  ),
  rc(
    'c',
    [],
    [
      ['P4', 0.25],
      ['page:about', 0.1],
    ],
  ),
];

describe('kept', () => {
  it('merges, sorts by score, cuts at the threshold and at top-k', () => {
    const chunks = [1, 2, 3, 4, 5, 6, 7].map((i) => ({ key: `P${i}`, score: i / 10 }));
    expect(kept(chunks, 0.25, 5).map((c) => c.key)).toEqual(['P7', 'P6', 'P5', 'P4', 'P3']);
    expect(kept(chunks, 0.55, 5).map((c) => c.key)).toEqual(['P7', 'P6']);
  });
});

describe('analyse', () => {
  it('reports hit rate, recall, context and noise per threshold', () => {
    const [t0, t3, t4] = analyse(cases, [0, 0.3, 0.4]);
    expect(t0).toMatchObject({ hitRate: 1, recall: 1, noise: 2, context: 2.5 });
    expect(t3).toMatchObject({ hitRate: 1, recall: 1, noise: 0, context: 2 });
    expect(t4).toMatchObject({ hitRate: 0.5, recall: 0.5, noise: 0 });
  });

  it('suggests the highest lossless threshold minus the margin', () => {
    const rows = analyse(cases, [0, 0.1, 0.2, 0.3, 0.35, 0.4]);
    expect(suggestThreshold(rows)).toBe(0.3);
    expect(suggestThreshold(rows, 0)).toBe(0.35);
    expect(suggestThreshold(analyse(cases, [0]), 0.05)).toBe(0);
  });

  it('lists the expected items a threshold would drop', () => {
    expect(losses(cases, 0.4)).toEqual([{ id: 'b', missing: ['page:shipping'] }]);
  });
});

describe('tuning cases from the dataset', () => {
  const all = loadDataset();
  const used = tuningCases(all);

  it('uses demo-shop single-turn cases and skips Track-B-only categories', () => {
    expect(used.length).toBeGreaterThan(40);
    expect(used.every((c: EvalCase) => c.site === 'demo' && !c.history?.length)).toBe(true);
    expect(used.some((c) => c.category === 'cross_tenant' || c.category === 'order_verified')).toBe(
      false,
    );
  });

  it('uses product keys and page:<id> sources as expected keys', () => {
    const keys = used.flatMap(expectedKeys);
    expect(keys).toContain('RB-TRX-BLK');
    expect(keys).toContain('page:shipping');
  });
});
