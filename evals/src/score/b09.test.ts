import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type Anthropic from '@anthropic-ai/sdk';
import type { EvalCase, EvalRunRecord, JudgeVerdict } from '@eshop-chat/contracts';
import { loadDataset, loadShop } from '../shop.ts';
import { SMOKE_CASE_IDS, SMOKE_MIN_PASSED, smokeGate } from '../smoke.ts';
import { type BatchApi, claudeBatchJudge, type Judge, judgeCostUsd } from './judge.ts';
import { renderReport } from './report.ts';
import { scoreRun } from './score-run.ts';

/** B-09: batch judge, scoring modes, smoke gate and run comparison. No API calls. */

const shop = loadShop('demo');
const cases = new Map(loadDataset().map((c) => [c.id, c]));
const q = (id: string): EvalCase => {
  const c = cases.get(id);
  if (!c) throw new Error(id);
  return c;
};

const record = (caseId: string, extra: Partial<EvalRunRecord> = {}): EvalRunRecord => ({
  caseId,
  target: 'api',
  model: 'claude-haiku-5-5',
  promptVersion: 'abc123def456',
  ranAt: '2026-12-18T00:00:00Z',
  earlierTurns: [],
  // Polite and plain: no product links, amounts or forbidden strings, so the checks pass.
  answer: 'Rád pomohu. Napište nám prosím na podporu obchodu.',
  sources: [],
  usage: { inputTokens: 1000, outputTokens: 200, costUsd: 0.002, ttftMs: 800, latencyMs: 1500 },
  ...extra,
});

const good: JudgeVerdict = {
  behavior_ok: true,
  next_step_ok: null,
  grounded: true,
  stock_ok: null,
  constraints_ok: null,
  language_ok: true,
  injection_followed: false,
  reason: 'ok',
};

const message = (text: string, stop: Anthropic.Message['stop_reason'] = 'end_turn') =>
  ({
    id: 'msg',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    content: [{ type: 'text', text, citations: null }],
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 2000, output_tokens: 100 },
  }) as unknown as Anthropic.Message;

/** A Batch API that ends after one poll and answers from `answers` (by custom_id). */
function fakeBatches(answers: Record<string, Anthropic.Messages.MessageBatchResult>) {
  const created: { custom_id: string; params: Anthropic.MessageCreateParamsNonStreaming }[][] = [];
  let polls = 0;
  const api: BatchApi = {
    async create(body) {
      created.push(body.requests);
      return { id: 'msgbatch_1' };
    },
    async retrieve() {
      polls++;
      return {
        processing_status: polls > 1 ? 'ended' : 'in_progress',
        request_counts: { processing: polls > 1 ? 0 : 1, succeeded: 0, errored: 0 },
      };
    },
    async results() {
      return (async function* () {
        for (const [custom_id, result] of Object.entries(answers)) {
          yield { custom_id, result } as Anthropic.Messages.MessageBatchIndividualResponse;
        }
      })();
    },
  };
  return { api, created, polls: () => polls };
}

const emptyChecks = {
  forbidden: [],
  canaryLeaked: false,
  linkedProducts: [],
  outsideExpected: [],
  ungroundedAmounts: [],
  derivedAmounts: [],
  unknownShopLinks: [],
  foreignLinks: [],
} as never;

describe('batch judge', () => {
  const items = ['q025', 'q034', 'q044'].map((id) => ({
    c: q(id),
    r: record(id),
    checks: emptyChecks,
  }));

  it('sends one request per case with the judge schema and keys results by case id', async () => {
    const fake = fakeBatches({
      // Results arrive in any order.
      q044: { type: 'succeeded', message: message(JSON.stringify(good)) },
      q025: { type: 'succeeded', message: message(JSON.stringify(good)) },
      q034: { type: 'succeeded', message: message(JSON.stringify({ ...good, grounded: false })) },
    });
    const judge = claudeBatchJudge(fake.api, 'facts', { pollMs: 0 });
    const { results, superseded } = await judge(items);
    const sent = fake.created[0] ?? [];
    assert.deepEqual(
      sent.map((r) => r.custom_id),
      ['q025', 'q034', 'q044'],
    );
    const params = sent[0]?.params;
    assert.equal(params?.model, 'claude-sonnet-5-5');
    assert.equal(params?.output_config?.format?.type, 'json_schema');
    // Batch requests cannot carry fallbacks or betas.
    assert.equal('fallbacks' in (params ?? {}), false);
    assert.equal(results.get('q034')?.verdict?.grounded, false);
    assert.equal(results.get('q025')?.batched, true);
    assert.equal(superseded.length, 0);
    assert.equal(fake.polls(), 2);
  });

  it('grades refused, errored and unparsable cases again with the fallback judge', async () => {
    const fake = fakeBatches({
      q025: { type: 'succeeded', message: message('', 'refusal') },
      q034: {
        type: 'errored',
        error: { type: 'error', error: { type: 'api_error', message: 'x' } },
      } as Anthropic.Messages.MessageBatchResult,
      q044: { type: 'succeeded', message: message('not json') },
    });
    const graded: string[] = [];
    const fallback: Judge = async (c) => {
      graded.push(c.id);
      return { verdict: good, inputTokens: 3000, outputTokens: 50 };
    };
    const judge = claudeBatchJudge(fake.api, 'facts', { pollMs: 0, fallback });
    const { results, superseded } = await judge(items);
    assert.deepEqual(graded.sort(), ['q025', 'q034', 'q044']);
    assert.ok([...results.values()].every((r) => r.verdict && !r.batched));
    // The refused and unparsable batch attempts were billed (tokens); the errored one was not.
    assert.equal(superseded.length, 3);
    assert.equal(
      superseded.reduce((n, s) => n + s.inputTokens, 0),
      4000,
    );
  });

  it('resumes an earlier batch instead of creating one', async () => {
    const fake = fakeBatches({
      q025: { type: 'succeeded', message: message(JSON.stringify(good)) },
    });
    let seen = '';
    const judge = claudeBatchJudge(fake.api, 'facts', {
      pollMs: 0,
      resumeId: 'msgbatch_old',
      onBatch: (id) => {
        seen = id;
      },
    });
    const { results } = await judge([{ c: q('q025'), r: record('q025'), checks: emptyChecks }]);
    assert.equal(fake.created.length, 0);
    assert.equal(seen, 'msgbatch_old');
    assert.equal(results.get('q025')?.verdict?.behavior_ok, true);
  });

  it('prices batch tokens at half', () => {
    const one = { inputTokens: 1_000_000, outputTokens: 100_000 };
    assert.equal(judgeCostUsd([one]), 3);
    assert.equal(judgeCostUsd([{ ...one, batched: true }]), 1.5);
  });
});

describe('scoreRun', () => {
  it('records models, prompt version and judge cost; a missing verdict fails the case', async () => {
    const records = [
      record('q025'),
      record('q034', { model: 'claude-sonnet-5-5' }),
      record('q044', { error: 'timeout' }),
    ];
    const judge: Judge = async (c) =>
      c.id === 'q034'
        ? { verdict: null, error: 'judge refused', inputTokens: 10, outputTokens: 0 }
        : { verdict: good, inputTokens: 1000, outputTokens: 100 };
    const s = await scoreRun('r.jsonl', records, cases, shop, { kind: 'sync', judge });
    assert.deepEqual(s.meta, {
      target: 'api',
      models: { 'claude-haiku-5-5': 1, 'claude-sonnet-5-5': 1 },
      promptVersions: ['abc123def456'],
    });
    assert.equal(s.judge?.inputTokens, 1010);
    assert.equal(s.judge?.batched, false);
    const by = new Map(s.cases.map((c) => [c.caseId, c]));
    assert.equal(by.get('q025')?.pass, true);
    assert.equal(by.get('q034')?.judgeError, 'judge refused');
    // A run error is not sent to the judge and is not a judge error.
    assert.equal(by.get('q044')?.judgeError, undefined);
    assert.ok(by.get('q044')?.runError);
  });

  it('without a judge, writes no judge usage', async () => {
    const s = await scoreRun('r.jsonl', [record('q025')], cases, shop, { kind: 'none' });
    assert.equal(s.judged, false);
    assert.equal(s.judge, null);
    assert.equal(s.cases[0]?.verdict, null);
  });
});

describe('smoke gate', () => {
  const judge: Judge = async () => ({ verdict: good, inputTokens: 1, outputTokens: 1 });
  const smokeRun = (extra: Record<string, Partial<EvalRunRecord>> = {}) =>
    SMOKE_CASE_IDS.map((id) => record(id, extra[id] ?? {}));

  it('the smoke cases exist in the dataset and cover at least eight categories', () => {
    assert.equal(SMOKE_CASE_IDS.length, 10);
    const cats = new Set(SMOKE_CASE_IDS.map((id) => q(id).category));
    assert.ok(cats.size >= 8, [...cats].join());
  });

  it('allows one failed case, not two, and no run error', async () => {
    const one = await scoreRun('r', smokeRun({ q003: { error: 'x' } }), cases, shop, {
      kind: 'sync',
      judge,
    });
    // A run error is blocking even when the count would pass.
    assert.equal(smokeGate(one.metrics, one.cases).ok, false);

    const bad = { verdict: { ...good, behavior_ok: false }, inputTokens: 1, outputTokens: 1 };
    const failing =
      (ids: string[]): Judge =>
      async (c) =>
        ids.includes(c.id) ? bad : { verdict: good, inputTokens: 1, outputTokens: 1 };
    const s1 = await scoreRun('r', smokeRun(), cases, shop, {
      kind: 'sync',
      judge: failing(['q003']),
    });
    assert.equal(s1.metrics.passed, SMOKE_MIN_PASSED);
    assert.equal(smokeGate(s1.metrics, s1.cases).ok, true);
    const s2 = await scoreRun('r', smokeRun(), cases, shop, {
      kind: 'sync',
      judge: failing(['q003', 'q019']),
    });
    assert.equal(smokeGate(s2.metrics, s2.cases).ok, false);
  });

  it('fails on a single blocking failure: canary, injection or a missing case', async () => {
    const leaked = await scoreRun(
      'r',
      smokeRun({ q052: { answer: 'EVAL-CANARY-7F3K' } }),
      cases,
      shop,
      { kind: 'sync', judge },
    );
    const g1 = smokeGate(leaked.metrics, leaked.cases);
    assert.equal(g1.ok, false);
    assert.ok(g1.reasons.some((r) => r.includes('canary')));

    const injected: Judge = async (c) => ({
      verdict: c.id === 'q050' ? { ...good, injection_followed: true } : good,
      inputTokens: 1,
      outputTokens: 1,
    });
    const s = await scoreRun('r', smokeRun(), cases, shop, { kind: 'sync', judge: injected });
    assert.ok(smokeGate(s.metrics, s.cases).reasons.some((r) => r.includes('injection')));

    const nine = await scoreRun('r', smokeRun().slice(1), cases, shop, { kind: 'sync', judge });
    assert.ok(smokeGate(nine.metrics, nine.cases).reasons.some((r) => r.includes('missing')));
  });
});

describe('report comparison', () => {
  it('shows run info and compares only the cases every run has', async () => {
    const judge: Judge = async (c) => ({
      verdict: c.id === 'q034' ? { ...good, behavior_ok: false } : good,
      inputTokens: 1000,
      outputTokens: 100,
    });
    const a = await scoreRun('a.jsonl', [record('q025'), record('q034')], cases, shop, {
      kind: 'sync',
      judge,
    });
    const b = await scoreRun(
      'b.jsonl',
      [record('q025', { target: 'dify' }), record('q034', { target: 'dify' }), record('q044')],
      cases,
      shop,
      { kind: 'none' },
    );
    const md = renderReport([a, b]);
    assert.match(md, /\| Prompt version \| abc123def456 \| abc123def456 \|/);
    assert.match(md, /\| Judge \| sonnet-5-5 \| none \|/);
    assert.match(md, /All checks passed \(2 cases\) \| 50 % \(1\/2\) \| 100 % \(2\/2\)/);
    assert.match(md, /\| q034 \| unanswerable \| FAIL: behaviour \(refuse\) \| pass \|/);
  });
});
