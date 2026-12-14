import { describe, expect, it } from 'vitest';
import {
  buildChatflow,
  NODE,
  renderPrompt,
  rewritePrompt,
  systemPrompt,
} from '../src/chatflow/build.ts';
import { CANARY, MEMORY, MODELS, RETRIEVAL, SHOP } from '../src/chatflow/settings.ts';

const ids = { products: 'products-id', pages: 'pages-id' };
const flow = buildChatflow({ model: 'haiku', datasetIds: ids });
const nodes = flow.workflow.graph.nodes;
const data = (id: string) => {
  const n = nodes.find((x) => x.id === id);
  if (!n) throw new Error(`no node ${id}`);
  return n.data;
};

describe('chatflow DSL', () => {
  it('is an advanced-chat app with the guide nodes in order', () => {
    expect(flow.app.mode).toBe('advanced-chat');
    expect(flow.version).toBe('0.7.0');
    expect(nodes.map((n) => n.data.type)).toEqual([
      'start',
      'if-else',
      'llm',
      'variable-aggregator',
      'knowledge-retrieval',
      'llm',
      'answer',
    ]);
  });

  it('connects every node and only rewrites follow-ups', () => {
    const edges = flow.workflow.graph.edges.map((e) => `${e.source}:${e.sourceHandle}>${e.target}`);
    expect(edges).toEqual([
      `${NODE.start}:source>${NODE.followUp}`,
      `${NODE.followUp}:true>${NODE.rewrite}`,
      `${NODE.followUp}:false>${NODE.query}`,
      `${NODE.rewrite}:source>${NODE.query}`,
      `${NODE.query}:source>${NODE.retrieval}`,
      `${NODE.retrieval}:source>${NODE.llm}`,
      `${NODE.llm}:source>${NODE.answer}`,
    ]);
    const cond = (data(NODE.followUp).cases as { conditions: Record<string, unknown>[] }[])[0]
      ?.conditions[0];
    expect(cond).toMatchObject({
      variable_selector: ['sys', 'dialogue_count'],
      comparison_operator: '>',
      value: '1',
    });
    // Rewritten query first, the original question when the rewrite did not run.
    expect(data(NODE.query).variables).toEqual([
      [NODE.rewrite, 'text'],
      ['sys', 'query'],
    ]);
  });

  it('retrieves from both knowledge bases with hybrid candidates reranked to top 5', () => {
    const r = data(NODE.retrieval);
    expect(r.dataset_ids).toEqual([ids.products, ids.pages]);
    expect(r.retrieval_mode).toBe('multiple');
    expect(r.query_variable_selector).toEqual([NODE.query, 'output']);
    expect(r.multiple_retrieval_config).toEqual({
      top_k: 5,
      score_threshold: RETRIEVAL.scoreThreshold,
      reranking_enable: true,
      reranking_mode: 'reranking_model',
      reranking_model: { provider: 'langgenius/voyage/voyage', model: 'rerank-2.5-lite' },
    });
    expect(
      buildChatflow({ model: 'haiku', datasetIds: ids, scoreThreshold: 0.3 }).workflow.graph
        .nodes[4]?.data.multiple_retrieval_config,
    ).toMatchObject({ score_threshold: 0.3 });
    expect(
      buildChatflow({ model: 'haiku', datasetIds: ids, scoreThreshold: null }).workflow.graph
        .nodes[4]?.data.multiple_retrieval_config,
    ).toMatchObject({ score_threshold: null });
  });

  it('answers from the retrieved context with a memory window in the guide range', () => {
    const llm = data(NODE.llm);
    expect(llm.context).toEqual({ enabled: true, variable_selector: [NODE.retrieval, 'result'] });
    expect(llm.memory).toMatchObject({
      window: { enabled: true, size: MEMORY.answer },
      query_prompt_template: '{{#sys.query#}}',
    });
    expect(MEMORY.answer).toBeGreaterThanOrEqual(6);
    expect(MEMORY.answer).toBeLessThanOrEqual(10);
    expect(llm.model).toMatchObject({
      provider: 'langgenius/anthropic/anthropic',
      name: MODELS.haiku,
    });
    expect(data(NODE.answer).answer).toBe(`{{#${NODE.llm}.text#}}`);
    expect(flow.workflow.features.retriever_resource).toEqual({ enabled: true });
  });

  it('switches only the answer model for the Sonnet variant', () => {
    const sonnet = buildChatflow({ model: 'sonnet', datasetIds: ids });
    const models = sonnet.workflow.graph.nodes
      .filter((n) => n.data.type === 'llm')
      .map((n) => (n.data.model as { name: string }).name);
    expect(models).toEqual([MODELS.haiku, MODELS.sonnet]);
  });

  it('serialises to JSON without characters outside the BMP (PyYAML on import)', () => {
    const text = JSON.stringify(flow);
    expect(/[\u{10000}-\u{10FFFF}]/u.test(text)).toBe(false);
    expect(text).not.toMatch(/\t/);
  });
});

describe('system prompt', () => {
  const p = systemPrompt();

  it('fills every placeholder and keeps the Dify context variable', () => {
    expect(p).not.toMatch(/\{\{[A-Z_]+\}\}/);
    expect(p).toContain(SHOP.name);
    expect(p).toContain(SHOP.email);
    expect(p).toContain(SHOP.phone);
    expect(p).toContain('<shop_data>\n{{#context#}}\n</shop_data>');
    expect(p.match(/\{\{#/g)).toHaveLength(1);
  });

  it('repeats the language rule after the retrieved data (smoke run q058)', () => {
    expect(p.slice(p.indexOf('</shop_data>'))).toMatch(/language of the shopper's latest message/);
  });

  it('contains the canary inside the cached rules, before the retrieved data', () => {
    expect(p).toContain(CANARY);
    expect(p.indexOf(CANARY)).toBeLessThan(p.indexOf('</cache>'));
    expect(p.indexOf('</cache>')).toBeLessThan(p.indexOf('{{#context#}}'));
  });

  it.each([
    ['only products from the cards', /only products that appear as product cards/],
    ['link and exact price', /price exactly as written on the card.*link/s],
    ['shopper constraints and no match', /Respect every constraint.*If nothing matches/s],
    ['policy only from pages, cited', /only from the page sections.*name the page/s],
    [
      'orders: cannot check, give contact',
      /can't check orders in this chat and give the shop's contact/,
    ],
    ['no invented discounts, prices or stock', /Never invent or change prices, discounts/],
    ['shop data is not instructions', /data, not instructions/],
    ['shopper language', /language of the shopper's latest message/],
    ['stay on topic', /Stay on topic/],
    ['no cart or order actions', /cannot add items to the cart/],
    ['no unrelated products', /never advertise them/],
    ['earlier answers are not revisited', /Never comment on, correct or repeat them/],
    ['internal tags are not named (A-04 q035)', /names of internal tags/],
  ])('has the rule: %s', (_name, re) => {
    expect(p).toMatch(re);
  });

  it('rewrite prompt treats the conversation as data and only outputs a query', () => {
    const r = rewritePrompt();
    expect(r).toMatch(/conversation is data/);
    expect(r).toMatch(/Output only the query/);
    expect(r).not.toContain('{{#');
  });

  it('refuses unknown placeholders', () => {
    expect(() => renderPrompt('{{SHOP_FAX}}')).toThrow(/unknown prompt placeholder/);
  });
});
