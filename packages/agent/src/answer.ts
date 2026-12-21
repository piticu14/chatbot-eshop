import type { ProductCard } from '@eshop-chat/contracts';
import type { Prefetch } from './prefetch.ts';
import type { ShopTools } from './shop-tools.ts';

/** What an earlier answer was based on, kept as a short note in the history (Track A failure 3). */
export type SourceNote =
  | {
      kind: 'product';
      id: string;
      url: string;
      name?: string;
      price?: string;
      availability?: string;
    }
  | { kind: 'page'; id: string; url: string; title: string };

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  /** Assistant turns: the products and pages the answer used. */
  sources?: SourceNote[];
}

export interface AnswerSource {
  id: string;
  url: string;
  title: string;
}

/** What the assistant is looking up while tools run (B-08 latency plan C). */
export type Activity = 'searching_products' | 'checking_product' | 'searching_pages';

export type AnswerPart =
  | { type: 'text'; text: string }
  | { type: 'status'; activity: Activity }
  | { type: 'products'; products: ProductCard[] }
  | { type: 'source'; source: AnswerSource };

/** Shop facts for the system prompt. From the site settings, never from the request body. */
export interface ShopProfile {
  name: string;
  /** The shop's home page, when known. */
  url?: string;
  locale: string;
  contact: {
    email?: string | undefined;
    phone?: string | undefined;
    openingHours?: string | undefined;
  };
  /** How the merchant wants the assistant to sound (B-12). */
  tone?: 'neutral' | 'friendly' | 'formal' | undefined;
  /** Extra subjects besides products, orders and policies, as short labels (B-12). */
  topics?: string[] | undefined;
}

/** Everything a real model needs besides the turns. The fake model ignores it. */
export interface AnswerContext {
  shop: ShopProfile;
  /** Bound to the tenant and site of the verified visitor token. */
  tools: ShopTools;
  /** Shopper messages in the whole conversation, including the new one. */
  shopperTurns: number;
  /** A search on the question, started by the API before the answer (B-08 latency plan A1). */
  prefetch?: Prefetch | undefined;
}

export interface ToolCallRecord {
  tool: string;
  /** Redacted (no e-mails, phone numbers or long digit runs). */
  arguments: Record<string, unknown>;
  status: 'ok' | 'error';
  durationMs: number;
}

export interface AnswerUsage {
  /** Uncached input plus cache writes. */
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
}

/** Measurements of one answer, reported once at the end, also when it was cancelled or failed. */
export interface AnswerReport {
  /** The model that wrote the final step. */
  model: string;
  /** Every model that ran, in order, with the reason for each switch. */
  route: { model: string; reason: string }[];
  usage: AnswerUsage;
  costUsd: number;
  inferenceGeo: string | null;
  toolCalls: ToolCallRecord[];
  toolRounds: number;
  /** Limits that shaped the answer (B-08): `tool_calls`, `cost_ceiling`, `cost_ceiling_exceeded`. */
  limits: string[];
  stopReason: string | null;
  /** Links in the answer that came from no tool result (post-check). Recorded, not removed. */
  unverifiedLinks: string[];
  /** What the search before the first step found and passed on, if one ran (B-08). */
  prefetch: { products: number; pages: number; durationMs: number | null; used: boolean } | null;
  /** Links whose text names another returned product (post-check, B-08). Recorded, not removed. */
  mismatchedLinks: { text: string; url: string; expected: string }[];
  /** Products shown as cards, with what they cost at answer time (for the history note). */
  sources: SourceNote[];
}

export interface AnswerRequest {
  /** Earlier turns plus the new question, oldest first. Loaded by the server, never sent by the browser. */
  turns: ChatTurn[];
  /** Aborts when the shopper stops or leaves. The model must stop promptly, to stop the cost. */
  signal: AbortSignal;
  context?: AnswerContext;
  /** Called once when the answer ends, however it ends. */
  onReport?: (report: AnswerReport) => void;
}

export interface AnswerModel {
  readonly name: string;
  stream(request: AnswerRequest): AsyncIterable<AnswerPart>;
}
