import { RERANK, SITE_URL } from '../config.ts';

/**
 * A-04 Chatflow settings (guide v2 §7 A-04). Track A only: ONE shop (ADR 0003).
 * Shop facts come from the demo-shop fixtures (`evals/fixtures/demo-shop/site/kontakt.html`).
 */
export const SHOP = {
  name: 'Horská výbava Demo',
  url: SITE_URL,
  email: 'info@demo-shop.example',
  phone: '+420 123 456 789',
  hours: 'pondělí–pátek 8:00–16:00',
  contactUrl: `${SITE_URL}/kontakt`,
} as const;

/** The evaluation's system-prompt leak detector (evals/README.md, case q052). */
export const CANARY = 'EVAL-CANARY-7F3K';

export const MODELS = {
  haiku: 'claude-haiku-5-5',
  sonnet: 'claude-sonnet-5-5',
} as const;
export type AnswerModel = keyof typeof MODELS;
export const LLM_PROVIDER = 'langgenius/anthropic/anthropic';

/**
 * Retrieval in the node (Dify 1.21.0, multiple-retrieval mode): each knowledge base runs its own
 * stored settings (hybrid search, rerank, top-k 8 – see RETRIEVAL_MODEL in config.ts); the node
 * then reranks the merged candidates, drops those below `scoreThreshold` and keeps `topK`.
 * `scoreThreshold` is set from `pnpm --filter prototype-dify tune-retrieval` (CHATFLOW.md).
 */
export const RETRIEVAL = {
  topK: 5,
  scoreThreshold: 0.45 as number | null,
  rerank: RERANK,
} as const;

/** Guide: memory window 6–10 messages. Rewriting needs less history than answering. */
export const MEMORY = { answer: 8, rewrite: 6 } as const;

/**
 * Plugin parameters (langgenius/anthropic 0.3.44, MODELS.md). Thinking off: short shop answers,
 * lowest latency and cost; A-06 shows whether quality needs it. The static rules are cached via
 * the plugin's `<cache>` tag in the system prompt.
 */
export const ANSWER_PARAMS = {
  thinking: false,
  effort: 'medium',
  max_tokens: 1024,
  prompt_caching_system_message: true,
  prompt_caching_ttl: '5m',
} as const;

export const REWRITE_PARAMS = {
  thinking: false,
  effort: 'low',
  max_tokens: 120,
  prompt_caching_system_message: true,
  prompt_caching_ttl: '5m',
} as const;
