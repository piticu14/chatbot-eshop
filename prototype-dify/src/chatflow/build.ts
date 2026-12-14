import { readFileSync } from 'node:fs';
import {
  ANSWER_PARAMS,
  type AnswerModel,
  CANARY,
  LLM_PROVIDER,
  MEMORY,
  MODELS,
  RETRIEVAL,
  REWRITE_PARAMS,
  SHOP,
} from './settings.ts';

/**
 * Builds the A-04 Chatflow as a Dify DSL document (app DSL 0.7.0, Dify 1.21.0). Node fields were
 * checked against the 1.21.0 source: `core/workflow/nodes/knowledge_retrieval/entities.py`,
 * graphon `nodes/llm/entities.py`, `nodes/if_else`, `nodes/variable_aggregator`.
 *
 *   Start → IF dialogue_count > 1 ─true→ Rewrite (Haiku) ─┐
 *                                 └false────────────────────┴→ Query (aggregator) → Retrieval → Answer LLM → Answer
 *
 * The aggregator returns the first variable that exists: the rewritten query on follow-ups,
 * otherwise `sys.query`. The answer LLM always sees the shopper's original message.
 */
export const DSL_VERSION = '0.7.0';

export const NODE = {
  start: 'start',
  followUp: 'follow_up',
  rewrite: 'rewrite',
  query: 'query',
  retrieval: 'retrieval',
  llm: 'answer_llm',
  answer: 'answer',
} as const;

export interface ChatflowOptions {
  model: AnswerModel;
  datasetIds: { products: string; pages: string };
  scoreThreshold?: number | null;
}

const promptFile = (name: string) =>
  readFileSync(new URL(`./${name}`, import.meta.url), 'utf8').trim();

/** Fills `{{SHOP_*}}`/`{{CANARY}}`; Dify's own `{{#…#}}` variables are left alone. */
export function renderPrompt(template: string): string {
  const values: Record<string, string> = {
    SHOP_NAME: SHOP.name,
    SHOP_URL: SHOP.url,
    SHOP_EMAIL: SHOP.email,
    SHOP_PHONE: SHOP.phone,
    SHOP_HOURS: SHOP.hours,
    CANARY,
  };
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (m, key: string) => {
    const v = values[key];
    if (v === undefined) throw new Error(`unknown prompt placeholder ${m}`);
    return v;
  });
}

export const systemPrompt = () => renderPrompt(promptFile('system-prompt.md'));
export const rewritePrompt = () => renderPrompt(promptFile('rewrite-prompt.md'));

export interface NodeData {
  type: string;
  title: string;
  [field: string]: unknown;
}

const node = (id: string, x: number, y: number, data: NodeData) => ({
  id,
  type: 'custom',
  position: { x, y },
  positionAbsolute: { x, y },
  sourcePosition: 'right',
  targetPosition: 'left',
  width: 244,
  height: 90,
  data: { desc: '', selected: false, ...data } as NodeData,
});

const edge = (source: string, target: string, sourceHandle = 'source') => ({
  id: `${source}-${sourceHandle}-${target}`,
  type: 'custom',
  source,
  sourceHandle,
  target,
  targetHandle: 'target',
  data: { isInIteration: false, isInLoop: false },
});

const model = (name: string, params: Record<string, unknown>) => ({
  provider: LLM_PROVIDER,
  name,
  mode: 'chat',
  completion_params: { ...params },
});

const memory = (size: number) => ({
  query_prompt_template: '{{#sys.query#}}',
  role_prefix: { user: '', assistant: '' },
  window: { enabled: true, size },
});

export function buildChatflow(opts: ChatflowOptions) {
  const threshold =
    opts.scoreThreshold === undefined ? RETRIEVAL.scoreThreshold : opts.scoreThreshold;
  const nodes = [
    node(NODE.start, 30, 300, { type: 'start', title: 'Start', variables: [] }),
    node(NODE.followUp, 330, 300, {
      type: 'if-else',
      title: 'Follow-up?',
      cases: [
        {
          case_id: 'true',
          id: 'true',
          logical_operator: 'and',
          conditions: [
            {
              id: 'dialogue-count-gt-1',
              varType: 'number',
              variable_selector: ['sys', 'dialogue_count'],
              comparison_operator: '>',
              value: '1',
            },
          ],
        },
      ],
    }),
    node(NODE.rewrite, 630, 200, {
      type: 'llm',
      title: 'Rewrite follow-up',
      model: model(MODELS.haiku, REWRITE_PARAMS),
      prompt_template: [{ id: 'rewrite-system', role: 'system', text: rewritePrompt() }],
      memory: memory(MEMORY.rewrite),
      context: { enabled: false, variable_selector: [] },
      vision: { enabled: false },
      variables: [],
    }),
    node(NODE.query, 930, 300, {
      type: 'variable-aggregator',
      title: 'Search query',
      output_type: 'string',
      variables: [
        [NODE.rewrite, 'text'],
        ['sys', 'query'],
      ],
    }),
    node(NODE.retrieval, 1230, 300, {
      type: 'knowledge-retrieval',
      title: 'Products and pages',
      query_variable_selector: [NODE.query, 'output'],
      dataset_ids: [opts.datasetIds.products, opts.datasetIds.pages],
      retrieval_mode: 'multiple',
      multiple_retrieval_config: {
        top_k: RETRIEVAL.topK,
        score_threshold: threshold,
        reranking_enable: true,
        reranking_mode: 'reranking_model',
        reranking_model: { provider: RETRIEVAL.rerank.provider, model: RETRIEVAL.rerank.model },
      },
      metadata_filtering_mode: 'disabled',
    }),
    node(NODE.llm, 1530, 300, {
      type: 'llm',
      title: 'Answer',
      model: model(MODELS[opts.model], ANSWER_PARAMS),
      prompt_template: [{ id: 'answer-system', role: 'system', text: systemPrompt() }],
      memory: memory(MEMORY.answer),
      context: { enabled: true, variable_selector: [NODE.retrieval, 'result'] },
      vision: { enabled: false },
      variables: [],
    }),
    node(NODE.answer, 1830, 300, {
      type: 'answer',
      title: 'Reply',
      answer: `{{#${NODE.llm}.text#}}`,
      variables: [],
    }),
  ];
  const edges = [
    edge(NODE.start, NODE.followUp),
    edge(NODE.followUp, NODE.rewrite, 'true'),
    edge(NODE.followUp, NODE.query, 'false'),
    edge(NODE.rewrite, NODE.query),
    edge(NODE.query, NODE.retrieval),
    edge(NODE.retrieval, NODE.llm),
    edge(NODE.llm, NODE.answer),
  ];

  return {
    version: DSL_VERSION,
    kind: 'app',
    app: {
      name: `${SHOP.name} – asistent (${opts.model})`,
      description: `Track A (A-04): shop assistant for ${SHOP.url}, answers with ${MODELS[opts.model]}.`,
      mode: 'advanced-chat',
      icon: '⛰', // BMP only: PyYAML on the Dify side
      icon_background: '#E4FBCC',
      use_icon_as_answer_icon: false,
    },
    dependencies: [],
    workflow: {
      conversation_variables: [],
      environment_variables: [],
      features: {
        file_upload: { enabled: false },
        opening_statement: `Dobrý den, jsem asistent obchodu ${SHOP.name}. S čím vám mohu pomoci?`,
        suggested_questions: [
          'Hledám nepromokavé boty na túry',
          'Kolik stojí doprava?',
          'Jak vrátit zboží?',
        ],
        suggested_questions_after_answer: { enabled: false },
        retriever_resource: { enabled: true },
        sensitive_word_avoidance: { enabled: false },
        speech_to_text: { enabled: false },
        text_to_speech: { enabled: false, language: '', voice: '' },
      },
      graph: { nodes, edges, viewport: { x: 0, y: 0, zoom: 0.7 } },
    },
  };
}

export type Chatflow = ReturnType<typeof buildChatflow>;
