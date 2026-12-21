import type { ProductCard } from '@eshop-chat/contracts';
import { captureLogs } from '@eshop-chat/observability/testing';
import { describe, expect, it, vi } from 'vitest';
import type { AnswerContext, AnswerPart, AnswerReport, ChatTurn } from '../src/answer.ts';
import {
  createClaudeModel,
  FINAL_MIN_TOKENS,
  MAX_TOKENS,
  MAX_TOOL_CALLS,
} from '../src/claude-model.ts';
import { PREFETCH_WAIT_MS, type Prefetched } from '../src/prefetch.ts';
import { CANARY, RULES } from '../src/prompt.ts';
import { fakeTools, type ScriptedReply, scriptedClient, TRAIL } from '../src/testing.ts';

const logs = captureLogs();

const MODELS = { fast: 'claude-haiku-5-5', strong: 'claude-sonnet-5-5' };

async function run(
  replies: ScriptedReply[],
  options: {
    question?: string;
    turns?: ChatTurn[];
    context?: Partial<AnswerContext>;
    signal?: AbortSignal;
    maxCostUsd?: number;
  } = {},
) {
  const { client, requests } = scriptedClient(replies);
  const model = createClaudeModel({
    client,
    models: MODELS,
    effort: 'low',
    inferenceGeo: 'global',
    ...(options.maxCostUsd === undefined ? {} : { maxCostUsd: options.maxCostUsd }),
  });
  const tools = fakeTools();
  let report: AnswerReport | undefined;
  const parts: AnswerPart[] = [];
  const turns = options.turns ?? [{ role: 'user', text: options.question ?? 'Máte běžecké boty?' }];
  for await (const part of model.stream({
    turns,
    signal: options.signal ?? new AbortController().signal,
    context: {
      shop: {
        name: 'Demo',
        url: 'https://shop.example/',
        locale: 'cs',
        contact: { email: 'a@shop.example' },
      },
      tools,
      shopperTurns: turns.filter((t) => t.role === 'user').length,
      ...options.context,
    },
    onReport: (r) => {
      report = r;
    },
  })) {
    parts.push(part);
  }
  const text = parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('');
  const cards = parts.flatMap((p) => (p.type === 'products' ? p.products : ([] as ProductCard[])));
  if (!report) throw new Error('no report');
  return { requests, tools, parts, text, cards, report };
}

const search = (input: object = { query: 'běžecké boty' }) => ({ name: 'search_products', input });

describe('tool loop', () => {
  it('runs a tool, feeds the result back and streams the answer with cards', async () => {
    const r = await run([
      { tools: [search()] },
      { text: `Doporučuji [${TRAIL.name}](${TRAIL.url}) za 2 290 Kč, skladem.` },
    ]);
    expect(r.text).toContain('TrailCo Trail X WP');
    expect(r.requests).toHaveLength(2);
    // The second request carries the tool_use and its result.
    const last = r.requests[1]?.messages ?? [];
    expect(last.at(-3)).toMatchObject({ role: 'assistant' });
    const result = ((last.at(-2)?.content ?? []) as { type: string; content: string }[])[0];
    expect(result?.type).toBe('tool_result');
    expect(JSON.parse(result?.content ?? '{}').matches[0]).toMatchObject({
      key: 'RB-TRX',
      price: '2 290 CZK',
      sizesInStock: ['42'],
    });
    // The language rule follows the tool results, so the answer step sees it last.
    expect(last.at(-1)).toEqual({
      role: 'system',
      content: 'Odpověz česky, v jazyce poslední zprávy zákazníka.',
    });
    expect(r.cards.map((c) => c.externalId)).toEqual(['RB-TRX-42']);
    expect(r.report.toolCalls).toEqual([
      expect.objectContaining({
        tool: 'search_products',
        status: 'ok',
        arguments: { query: 'běžecké boty' },
      }),
    ]);
    expect(r.report.toolRounds).toBe(1);
    expect(r.report.sources).toEqual([
      expect.objectContaining({
        kind: 'product',
        id: 'RB-TRX',
        price: '2290 CZK',
        availability: 'in_stock',
      }),
    ]);
  });

  it('announces each lookup as soon as the tool call starts, before any answer text', async () => {
    const r = await run([
      { tools: [search(), { name: 'search_pages', input: { query: 'doprava' } }] },
      { tools: [{ name: 'get_product', input: { externalId: 'RB-TRX' } }] },
      { text: 'Hotovo.' },
    ]);
    expect(r.parts.map((p) => (p.type === 'status' ? p.activity : p.type))).toEqual([
      'searching_products',
      'searching_pages',
      'checking_product',
      'text',
    ]);
  });

  it('sends the rules with the canary, the shop block and the tools, all cached', async () => {
    const r = await run([{ text: 'Dobrý den.' }]);
    const request = r.requests[0];
    const system = request?.system as { text: string; cache_control?: unknown }[];
    expect(system[0]?.text).toBe(RULES);
    expect(system[0]?.text).toContain(CANARY);
    expect(system[0]?.cache_control).toEqual({ type: 'ephemeral' });
    expect(system[1]?.text).toContain('Contact e-mail: a@shop.example');
    expect(request?.cache_control).toEqual({ type: 'ephemeral' });
    expect(request?.tools?.map((t) => (t as { name: string }).name)).toEqual([
      'search_products',
      'get_product',
      'search_pages',
    ]);
    expect(request?.output_config).toEqual({ effort: 'low' });
    expect(request?.inference_geo).toBe('global');
  });

  it('offers only the tools of the site capabilities', async () => {
    const r = await run([{ text: 'Ok.' }], {
      context: { tools: { ...fakeTools(), capabilities: ['pages'] } },
    });
    expect(r.requests[0]?.tools?.map((t) => (t as { name: string }).name)).toEqual([
      'search_pages',
    ]);
  });

  it('refuses a tool the site does not have and arguments outside the schema', async () => {
    const r = await run(
      [
        {
          tools: [search(), search({ query: 'boty', tenantId: 'ten_other', siteId: 'site_other' })],
        },
        { text: 'Hotovo.' },
      ],
      { context: { tools: { ...fakeTools(), capabilities: ['pages'] } } },
    );
    expect(r.report.toolCalls.map((c) => c.status)).toEqual(['error', 'error']);
    expect(r.tools.calls).toEqual([]);
  });

  it(`stops offering tools after ${MAX_TOOL_CALLS} calls in single rounds`, async () => {
    const loops = Array.from({ length: MAX_TOOL_CALLS }, () => ({ tools: [search()] }));
    const r = await run([...loops, { text: 'Tady je, co jsem našel.' }]);
    expect(r.requests).toHaveLength(MAX_TOOL_CALLS + 1);
    expect(r.requests[MAX_TOOL_CALLS - 1]?.tool_choice).toBeUndefined();
    expect(r.requests[MAX_TOOL_CALLS]?.tool_choice).toEqual({ type: 'none' });
    expect(r.report.toolRounds).toBe(MAX_TOOL_CALLS);
    expect(r.report.limits).toEqual(['tool_calls']);
  });

  it(`runs at most ${MAX_TOOL_CALLS} calls also when they come in parallel`, async () => {
    const three = { tools: [search(), search(), search()] };
    const r = await run([three, three, { text: 'Hotovo.' }]);
    expect(r.tools.calls).toHaveLength(MAX_TOOL_CALLS);
    expect(r.report.toolCalls).toHaveLength(MAX_TOOL_CALLS);
    // The call over the limit still gets a result, or the API would reject the conversation.
    const results = (r.requests[2]?.messages.at(-2)?.content ?? []) as {
      tool_use_id: string;
      is_error?: boolean;
      content: string;
    }[];
    expect(results.map((x) => x.tool_use_id)).toEqual(['toolu_2_0', 'toolu_2_1', 'toolu_2_2']);
    expect(results[2]).toMatchObject({ is_error: true });
    expect(results[2]?.content).toContain('tool limit reached');
    expect(r.requests[2]?.tool_choice).toEqual({ type: 'none' });
    expect(r.report.limits).toEqual(['tool_calls']);
  });

  it('never runs a tool call cut off at max_tokens', async () => {
    const r = await run([{ tools: [search()], stop: 'max_tokens' }]);
    expect(r.tools.calls).toEqual([]);
    expect(r.report.stopReason).toBe('max_tokens');
  });

  it('reports usage even when the shopper stops the answer', async () => {
    const controller = new AbortController();
    const { client } = scriptedClient([{ text: 'jedna dva tři čtyři pět šest' }]);
    const model = createClaudeModel({
      client,
      models: MODELS,
      effort: 'low',
      inferenceGeo: 'global',
    });
    const onReport = vi.fn();
    const stream = model.stream({
      turns: [{ role: 'user', text: 'Ahoj' }],
      signal: controller.signal,
      context: {
        shop: { name: 'D', locale: 'cs', contact: {} },
        tools: fakeTools(),
        shopperTurns: 1,
      },
      onReport,
    });
    for await (const _ of stream) {
      controller.abort();
      break;
    }
    expect(onReport).toHaveBeenCalledOnce();
    expect(onReport.mock.calls[0]?.[0]).toMatchObject({ toolCalls: [], sources: [] });
  });
});

describe('routing', () => {
  it('uses Haiku by default, without fallbacks', async () => {
    const r = await run([{ text: 'Ano.' }], { question: 'Máte stany?' });
    expect(r.requests[0]?.model).toBe('claude-haiku-5-5');
    expect(r.requests[0]).not.toHaveProperty('fallbacks');
    expect(r.report.route).toEqual([{ model: 'claude-haiku-5-5', reason: 'default' }]);
  });

  it.each([
    ['comparison', 'Jaký je rozdíl mezi Trail X a Road 2?'],
    ['two conditions', 'Pánské běžecké boty do 2500 Kč'],
    ['size and stock', 'Boty velikost 42 skladem'],
  ])('starts on Sonnet with server-side fallbacks for a %s', async (_, question) => {
    const r = await run([{ text: 'Ano.' }], { question });
    expect(r.requests[0]).toMatchObject({
      model: 'claude-sonnet-5-5',
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
  });

  it('starts on Sonnet for a conversation over 8 turns', async () => {
    const turns: ChatTurn[] = Array.from({ length: 9 }, (_, i) => [
      { role: 'user' as const, text: `Otázka ${i}` },
      { role: 'assistant' as const, text: `Odpověď ${i}` },
    ])
      .flat()
      .slice(0, 17);
    const r = await run([{ text: 'Ano.' }], { turns });
    expect(r.requests[0]?.model).toBe('claude-sonnet-5-5');
  });

  it('lets Sonnet write the answer when the search found nothing convincing', async () => {
    const weak = { ...TRAIL, relevance: 0.5 };
    const { client, requests } = scriptedClient([{ tools: [search()] }, { text: 'Nic přesného.' }]);
    const model = createClaudeModel({
      client,
      models: MODELS,
      effort: 'low',
      inferenceGeo: 'global',
    });
    let report: AnswerReport | undefined;
    for await (const _ of model.stream({
      turns: [{ role: 'user', text: 'Máte boty na běžky?' }],
      signal: new AbortController().signal,
      context: {
        shop: { name: 'D', locale: 'cs', contact: {} },
        tools: fakeTools({ searchProducts: async () => ({ matches: [weak], alternatives: [] }) }),
        shopperTurns: 1,
      },
      onReport: (r) => {
        report = r;
      },
    })) {
      // drain
    }
    expect(requests.map((r) => r.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
    expect(report?.route[1]?.reason).toMatch(/relevance 0.50 < 0.6/);
  });

  it('lets Sonnet write the answer when the search used two conditions', async () => {
    const r = await run([
      { tools: [search({ query: 'boty', size: '42', inStock: true })] },
      { text: 'Tady jsou.' },
    ]);
    expect(r.requests.map((x) => x.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
    expect(r.report.route[1]?.reason).toBe('2 search conditions');
  });

  it('retries a Haiku refusal once on Sonnet', async () => {
    const r = await run([{ stop: 'refusal' }, { text: 'Rád pomohu.' }]);
    expect(r.requests.map((x) => x.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
    expect(r.report.route.at(-1)?.reason).toBe('refusal');
    expect(r.text).toBe('Rád pomohu.');
  });
});

describe('post-check', () => {
  it('shows cards only for products a tool returned, and reports other links', async () => {
    const r = await run([
      { tools: [search()] },
      {
        text: `Máme [${TRAIL.name}](${TRAIL.url}) a také [Super boty](https://shop.example/p/neexistuje) nebo [jinde](https://other.example/x).`,
      },
    ]);
    expect(r.cards.map((c) => c.name)).toEqual([TRAIL.name]);
    expect(r.report.unverifiedLinks).toEqual([
      'https://shop.example/p/neexistuje',
      'https://other.example/x',
    ]);
    // The streamed text is not rewritten.
    expect(r.text).toContain('Super boty');
  });

  it('records a product name linked to another product page (q037)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const red = {
      ...TRAIL,
      key: 'JK-RED',
      externalId: 'JK-RED',
      name: 'Bunda Storm, červená',
      url: 'https://shop.example/p/storm-red',
    };
    const black = {
      ...TRAIL,
      key: 'JK-BLK',
      externalId: 'JK-BLK',
      name: 'Bunda Storm, černá',
      url: 'https://shop.example/p/storm-black',
    };
    const { client } = scriptedClient([
      { tools: [search()] },
      {
        text: `Máme [Bunda Storm, červená](${black.url}) a [Bunda Storm, černá](${black.url}?velikost=M).`,
      },
    ]);
    const model = createClaudeModel({
      client,
      models: MODELS,
      effort: 'low',
      inferenceGeo: 'global',
    });
    let report: AnswerReport | undefined;
    for await (const _ of model.stream({
      turns: [{ role: 'user', text: 'Bundy?' }],
      signal: new AbortController().signal,
      context: {
        shop: { name: 'D', locale: 'cs', contact: {} },
        tools: fakeTools({
          searchProducts: async () => ({ matches: [red, black], alternatives: [] }),
        }),
        shopperTurns: 1,
      },
      onReport: (r) => {
        report = r;
      },
    })) {
      // drain
    }
    expect(report?.mismatchedLinks).toEqual([
      { text: 'Bunda Storm, červená', url: black.url, expected: 'Bunda Storm, černá' },
    ]);
    expect(report?.unverifiedLinks).toEqual([]);
    warn.mockRestore();
  });

  it('shows no card for a product the answer does not mention', async () => {
    const r = await run([{ tools: [search()] }, { text: 'Nic takového nemáme.' }]);
    expect(r.cards).toEqual([]);
  });

  it('cites a page only when the answer links it', async () => {
    const r = await run([
      { tools: [{ name: 'search_pages', input: { query: 'dobírka' } }] },
      { text: 'Dobírka stojí 39 Kč ([Platba](https://shop.example/platba)).' },
    ]);
    expect(r.parts.filter((p) => p.type === 'source')).toEqual([
      {
        type: 'source',
        source: { id: 'payment', url: 'https://shop.example/platba', title: 'Platba' },
      },
    ]);
  });
});

describe('cost and usage', () => {
  it('adds up tokens and cost over the tool rounds', async () => {
    const usage = {
      input_tokens: 1000,
      output_tokens: 100,
      cache_read_input_tokens: 2000,
      cache_creation_input_tokens: 500,
    };
    const r = await run([
      { tools: [search()], usage },
      { text: 'Ok.', usage },
    ]);
    expect(r.report.usage).toEqual({
      inputTokens: 3000,
      cacheReadTokens: 4000,
      cacheWriteTokens: 1000,
      outputTokens: 200,
    });
    // Haiku 5.5: 2 × (1000 × 0.10 + 500 × 0.125 + 2000 × 0.01 + 100 × 0.50) / 1M
    expect(r.report.costUsd).toBeCloseTo(0.000465, 9);
    expect(r.report.inferenceGeo).toBe('global');
  });
});

describe('history', () => {
  it('keeps earlier sources as a note and repeats the language rule last', async () => {
    const r = await run([{ text: 'Ano, 39 Kč.' }], {
      turns: [
        { role: 'user', text: 'Kolik stojí dobírka?' },
        {
          role: 'assistant',
          text: 'Dobírka stojí 39 Kč.',
          sources: [
            { kind: 'page', id: 'payment', url: 'https://shop.example/platba', title: 'Platba' },
          ],
        },
        { role: 'user', text: 'Opravdu?' },
      ],
    });
    const messages = r.requests[0]?.messages ?? [];
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'system']);
    expect(JSON.stringify(messages[1])).toContain('<answer_sources>');
    expect(JSON.stringify(messages[1])).toContain('https://shop.example/platba');
    expect(messages[3]?.content).toBe("Reply in the language of the shopper's latest message.");
  });
});

describe('cost ceiling', () => {
  it(`caps every request at ${MAX_TOKENS} output tokens and leaves a cheap answer alone`, async () => {
    const r = await run([{ tools: [search()] }, { text: 'Hotovo.' }], { maxCostUsd: 0.05 });
    expect(r.requests.map((q) => q.max_tokens)).toEqual([MAX_TOKENS, MAX_TOKENS]);
    expect(r.requests[1]?.tool_choice).toBeUndefined();
    expect(r.report.limits).toEqual([]);
  });

  it('makes the next request the final one when a full step would pass the ceiling', async () => {
    // Sonnet (comparison). The first request costs 1000 × $2 + 100 × $10 per million = $0.003.
    // A full second step would need about $0.001 of input plus 1,500 × $10 per million = $0.015.
    const r = await run([{ tools: [search()] }, { text: 'Porovnání.' }], {
      question: 'Porovnej Trail X a Road 2',
      maxCostUsd: 0.01,
    });
    expect(r.requests[0]?.model).toBe('claude-sonnet-5-5');
    expect(r.requests[1]?.tool_choice).toEqual({ type: 'none' });
    const maxTokens = r.requests[1]?.max_tokens ?? 0;
    expect(maxTokens).toBeGreaterThanOrEqual(FINAL_MIN_TOKENS);
    expect(maxTokens).toBeLessThan(MAX_TOKENS);
    expect(r.report.costUsd).toBeLessThanOrEqual(0.01);
    expect(r.report.limits).toEqual(['cost_ceiling']);
  });

  it('reports an answer that still went over the ceiling', async () => {
    logs.reset();
    const r = await run(
      [{ tools: [search()] }, { text: 'Porovnání.', usage: { input_tokens: 20_000 } }],
      { question: 'Porovnej Trail X a Road 2', maxCostUsd: 0.01 },
    );
    expect(r.report.costUsd).toBeGreaterThan(0.01);
    expect(r.report.limits).toEqual(['cost_ceiling', 'cost_ceiling_exceeded']);
    expect(logs.entries).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        msg: 'Answer cost over the ceiling',
        ceilingUsd: 0.01,
      }),
    );
  });
});

describe('search before the first step (latency plan A1)', () => {
  const prefetched = (products: (typeof TRAIL)[], delayMs = 0) => ({
    activity: 'searching_products' as const,
    result: new Promise<Prefetched>((resolve) =>
      setTimeout(() => resolve({ products, pages: [], records: [], durationMs: delayMs }), delayMs),
    ),
  });

  it('adds the found products after the question and reports them', async () => {
    const r = await run([{ text: `Máme [${TRAIL.name}](${TRAIL.url}).` }], {
      context: { prefetch: prefetched([TRAIL]) },
    });
    expect(r.parts[0]).toEqual({ type: 'status', activity: 'searching_products' });
    const question = r.requests[0]?.messages.findLast((m) => m.role === 'user');
    expect(JSON.stringify(question?.content)).toContain('<prefetched_search>');
    expect(r.cards.map((c) => c.externalId)).toEqual([TRAIL.externalId]);
    expect(r.report.prefetch).toMatchObject({ products: 1, pages: 0, used: true });
  });

  it('adds nothing when nothing relevant was found', async () => {
    const r = await run([{ text: 'Nic takového nemáme.' }], {
      context: { prefetch: prefetched([]) },
    });
    expect(JSON.stringify(r.requests[0]?.messages)).not.toContain('prefetched_search');
    expect(r.report.prefetch).toMatchObject({ used: false });
  });

  it(`answers without a search that takes longer than ${PREFETCH_WAIT_MS} ms`, async () => {
    const started = performance.now();
    const r = await run([{ text: 'Hledám.' }], {
      context: { prefetch: prefetched([TRAIL], PREFETCH_WAIT_MS + 400) },
    });
    expect(performance.now() - started).toBeLessThan(PREFETCH_WAIT_MS + 300);
    expect(JSON.stringify(r.requests[0]?.messages)).not.toContain('prefetched_search');
    expect(r.report.prefetch).toMatchObject({ used: false, durationMs: null });
  });
});
