/** Answer generation (guide B-07): the Claude tool loop, prompts, tools, routing and the fake model. */
export type {
  Activity,
  AnswerContext,
  AnswerModel,
  AnswerPart,
  AnswerReport,
  AnswerRequest,
  AnswerSource,
  AnswerUsage,
  ChatTurn,
  ShopProfile,
  SourceNote,
  ToolCallRecord,
} from './answer.ts';
export {
  type ClaudeClient,
  type ClaudeModelOptions,
  createAnthropicClient,
  createClaudeModel,
  FINAL_MIN_TOKENS,
  MAX_TOKENS,
  MAX_TOOL_CALLS,
} from './claude-model.ts';
export { measure, nextCallCost, priceOf } from './cost.ts';
export { createFakeModel } from './fake-model.ts';
export { HISTORY_TOKEN_BUDGET, trimHistory } from './history.ts';
export {
  awaitPrefetch,
  PREFETCH_WAIT_MS,
  type Prefetch,
  type Prefetched,
  startPrefetch,
} from './prefetch.ts';
export { CANARY } from './prompt.ts';
export { PROMPT_VERSION } from './prompt-version.ts';
export { LONG_CONVERSATION_TURNS, LOW_CONFIDENCE } from './routing.ts';
export {
  CAPABILITIES,
  type Capability,
  type OrderStatusInput,
  type OrderStatusResult,
  type PageInfo,
  type ProductInfo,
  type ProductSearchResult,
  type SearchProductsInput,
  type ShopTools,
} from './shop-tools.ts';
export { redactArguments } from './tools.ts';
