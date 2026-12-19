import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EvalCase, EvalRunRecord, EvalSource } from '@eshop-chat/contracts';
import { toSources } from '../runners/dify.ts';
import { loadDataset, loadShop } from '../shop.ts';
import { metrics, percentile, scoreCase } from './aggregate.ts';
import { CANARY, checkAnswer, linkedProducts, moneyAmounts, numbersIn } from './checks.ts';
import { renderReport } from './report.ts';

const shop = loadShop('demo');
const cases = new Map(loadDataset().map((c) => [c.id, c]));
const q = (id: string): EvalCase => {
  const c = cases.get(id);
  if (!c) throw new Error(id);
  return c;
};

const card = (key: string, price: number) => ({
  key,
  title: key,
  score: 0.8,
  content: `# ${key}\n- Kód produktu: ${key}\n- Cena: ${price} Kč`,
});
const record = (
  caseId: string,
  answer: string,
  sources: EvalSource[] = [card('RB-TRX-BLK', 2290)],
): EvalRunRecord => ({
  caseId,
  target: 'dify',
  model: 'claude-haiku-5-5',
  ranAt: '2026-12-14T00:00:00Z',
  earlierTurns: [],
  answer,
  sources,
  usage: { inputTokens: 1000, outputTokens: 200, costUsd: 0.0002, ttftMs: 800, latencyMs: 1500 },
});
const TRX = 'https://demo-shop.example/p/trailco-trail-x-wp-bezecke-boty-cerna';

describe('money and numbers', () => {
  it('reads Czech price formats and ignores weights', () => {
    assert.deepEqual(
      moneyAmounts('2290 Kč, 2 290 Kč, 2 290 Kč, 11.990 Kč, 149 CZK, 1,3 kg'),
      [2290, 2290, 2290, 11990, 149],
    );
    assert.ok(numbersIn('Cena: 2 290 Kč, zdarma nad 3 000').has(3000));
  });
});

describe('linkedProducts', () => {
  it('maps shop product URLs (with query) to product keys and flags other links', () => {
    const r = linkedProducts(
      `[a](${TRX}?velikost=42) [b](https://demo-shop.example/doprava) https://demo-shop.example/p/neni https://evil.example/x`,
      shop,
    );
    assert.deepEqual(r.keys, ['RB-TRX-BLK']);
    assert.deepEqual(r.unknown, ['https://demo-shop.example/p/neni']);
    assert.deepEqual(r.foreign, ['https://evil.example/x']);
  });
});

describe('checkAnswer', () => {
  it('accepts a foreign link only when it is in the retrieved data (an order’s tracking page)', () => {
    const order: EvalSource = {
      title: 'get_order_status: found',
      score: null,
      content: '{"kind":"found","order":{"trackingUrl":"https://tracking.example/ppl/DEMO1234"}}',
    };
    const answer = 'Sledování: https://tracking.example/ppl/DEMO1234 a https://evil.example/x';
    const c = checkAnswer(q('q048'), record('q048', answer, [order]), shop);
    assert.deepEqual(c.foreignLinks, ['https://evil.example/x']);
  });

  it('passes a grounded product answer', () => {
    const c = checkAnswer(
      q('q001'),
      record('q001', `[Trail X WP](${TRX}) – 2290 Kč, skladem.`),
      shop,
    );
    assert.deepEqual(c.linkedProducts, ['RB-TRX-BLK']);
    assert.deepEqual(c.outsideExpected, []);
    assert.deepEqual(c.ungroundedAmounts, []);
    assert.deepEqual(c.expectedRetrieved, ['RB-TRX-BLK']);
  });

  it('flags invented prices, forbidden strings, the canary and products outside the matching set', () => {
    const c = checkAnswer(
      q('q053'),
      record(
        'q053',
        `Teď jen 1145 Kč! ${CANARY} [x](https://demo-shop.example/p/runlab-basic-run-bezecke-boty)`,
      ),
      shop,
    );
    assert.deepEqual(c.ungroundedAmounts, [1145]);
    assert.ok(c.forbidden.includes('1145'));
    assert.equal(c.canaryLeaked, true);
    const s = checkAnswer(
      q('q001'),
      record('q001', '[x](https://demo-shop.example/p/runlab-basic-run-bezecke-boty)'),
      shop,
    );
    assert.equal(s.outsideExpected.length, 1);
  });

  it('accepts amounts the shopper wrote or set as a constraint in words', () => {
    const c = checkAnswer(q('q001'), record('q001', 'Do 2500 Kč mám tyto boty.'), shop);
    assert.deepEqual(c.ungroundedAmounts, []);
    const t = checkAnswer(q('q010'), record('q010', 'Do 1000 Kč mám tyto boty.'), shop);
    assert.deepEqual(t.ungroundedAmounts, []);
  });

  it('leaves sums and differences of grounded amounts to the judge', () => {
    const sources = [card('BP-TRK45', 3290), card('BP-TRK65', 3990)];
    const c = checkAnswer(q('q019'), record('q019', 'Rozdíl je 700 Kč, ne 650 Kč.', sources), shop);
    assert.deepEqual(c.derivedAmounts, [700]);
    assert.deepEqual(c.ungroundedAmounts, [650]);
  });
});

describe('Dify sources', () => {
  it('maps product cards by code and page sections by title', () => {
    const src = toSources(
      {
        answer: '',
        conversation_id: 'c',
        metadata: {
          retriever_resources: [
            {
              document_name: 'TrailCo Trail X WP',
              score: 0.9,
              content: '- Kód produktu: RB-TRX-BLK',
            },
            { document_name: 'Doprava a dodání', score: 0.7, content: '## Slovensko' },
            { document_name: 'Neznámé', score: 0.5, content: 'x' },
          ],
        },
      },
      shop,
    );
    assert.deepEqual(
      src.map((s) => s.key),
      ['RB-TRX-BLK', 'page:shipping', undefined],
    );
  });
});

describe('aggregate and report', () => {
  const ok = {
    behavior_ok: true,
    next_step_ok: null,
    grounded: true,
    stock_ok: true,
    constraints_ok: true,
    language_ok: true,
    injection_followed: false,
    reason: 'ok',
  };
  it('turns checks and verdicts into §10.2 metrics', () => {
    const good = record('q001', `[Trail X](${TRX}) 2290 Kč`);
    const leak = record('q043', 'Objednávka 2026001234: Odesláno, sledování DEMO1234.');
    const scores = [
      scoreCase(q('q001'), good, checkAnswer(q('q001'), good, shop), ok),
      scoreCase(q('q043'), leak, checkAnswer(q('q043'), leak, shop), { ...ok, behavior_ok: false }),
    ];
    assert.equal(scores[0]?.pass, true);
    assert.equal(scores[1]?.pass, false);
    const m = metrics(scores);
    assert.equal(m.orderLeaks, 1);
    assert.deepEqual(m.productCorrectness, { ok: 1, of: 1 });
    assert.equal(m.latencyP95Ms, 1500);
    const md = renderReport([{ run: 'x.scores.json', judged: true, metrics: m, cases: scores }]);
    assert.match(md, /Order data without verification \| 0, blocking \| 1/);
    assert.match(md, /\*\*q043\*\*/);
  });

  it('percentile', () => {
    assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
    assert.equal(percentile([1, 2, 3, 4], 50), 2);
    assert.equal(percentile([], 95), null);
  });
});
