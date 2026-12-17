import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadDataset } from '../shop.ts';
import { caseRecall, constraintFilters, retrievalCases, summarise } from './recall.ts';

describe('retrieval recall', () => {
  it('uses the scorer formula: found ÷ min(expected, 5), top 5 only', () => {
    assert.equal(caseRecall({ expected: ['a', 'b'], retrieved: ['b', 'x'] }), 0.5);
    const many = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    assert.equal(caseRecall({ expected: many, retrieved: ['a', 'b', 'c', 'd', 'e', 'f'] }), 1);
    assert.equal(caseRecall({ expected: ['f'], retrieved: ['a', 'b', 'c', 'd', 'e', 'f'] }), 0);
  });

  it('summarises recall and hit rate', () => {
    const row = summarise('x', [
      { id: '1', category: 'policy', type: 'page', expected: ['a'], retrieved: ['a'] },
      { id: '2', category: 'policy', type: 'page', expected: ['a', 'b'], retrieved: ['b'] },
      { id: '3', category: 'policy', type: 'page', expected: ['a'], retrieved: [] },
    ]);
    assert.deepEqual(row, { label: 'x', cases: 3, recall: 0.5, hitRate: 2 / 3 });
  });

  it('takes product and page cases of one site from the dataset', () => {
    const cases = retrievalCases(loadDataset(), 'demo');
    const q001 = cases.find((c) => c.case.id === 'q001');
    assert.deepEqual(q001?.expected, ['RB-TRX-BLK', 'RB-TRXW']);
    assert.equal(q001?.type, 'product');
    assert.ok(cases.some((c) => c.type === 'page' && c.expected.includes('shipping')));
    assert.ok(cases.every((c) => c.case.site === 'demo' && c.expected.length > 0));
    assert.ok(q001);
    assert.deepEqual(constraintFilters(q001.case), {
      maxPrice: 2500,
      inStock: true,
      category: 'Běžecké boty',
    });
  });
});
