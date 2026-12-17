import type Anthropic from '@anthropic-ai/sdk';
import type { AnswerUsage } from './answer.ts';

/**
 * USD per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing (checked
 * 2026-12-17). Re-check monthly (guide §10.4). 5-minute cache writes only: we never ask for 1 hour.
 */
interface Price {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

const PRICES: Record<
  string,
  { standard: Price; overThreshold?: { tokens: number; price: Price } }
> = {
  'claude-haiku-5-5': {
    standard: { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 },
    // Haiku 5.5 bills a whole request at higher prices when its prompt is over 100,000 tokens.
    overThreshold: {
      tokens: 100_000,
      price: { input: 0.5, cacheWrite: 0.625, cacheRead: 0.05, output: 2.5 },
    },
  },
  'claude-sonnet-5-5': {
    standard: { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
  },
  // Server-side fallback target for Sonnet 5.5 refusals.
  'claude-sonnet-5': {
    standard: { input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 },
  },
};

/** `inference_geo: "us"` costs 1.1× on every token category (Claude 4.6 and later). */
const US_MULTIPLIER = 1.1;

interface Tokens {
  input_tokens: number;
  cache_creation_input_tokens: number | null;
  cache_read_input_tokens: number | null;
  output_tokens: number;
}

export function priceOf(model: string, t: Tokens, inferenceGeo: string | null): number {
  const entry = PRICES[model];
  if (!entry) {
    // An unknown model must not make the cost look free: fail loudly in tests, log in production.
    throw new Error(`No price for model ${model}`);
  }
  const write = t.cache_creation_input_tokens ?? 0;
  const read = t.cache_read_input_tokens ?? 0;
  const prompt = t.input_tokens + write + read;
  const p =
    entry.overThreshold && prompt > entry.overThreshold.tokens
      ? entry.overThreshold.price
      : entry.standard;
  const usd =
    (t.input_tokens * p.input +
      write * p.cacheWrite +
      read * p.cacheRead +
      t.output_tokens * p.output) /
    1_000_000;
  return inferenceGeo === 'us' ? usd * US_MULTIPLIER : usd;
}

/**
 * Cost and tokens of one response. With a server-side fallback, `usage.iterations` lists every
 * attempt with its own model; the top-level usage covers only the attempt that answered.
 */
export function measure(message: Anthropic.Beta.BetaMessage): {
  usage: AnswerUsage;
  costUsd: number;
} {
  const geo = message.usage.inference_geo ?? null;
  const attempts = (message.usage.iterations ?? []).flatMap((i) =>
    i.type === 'message' || i.type === 'fallback_message'
      ? [{ model: i.model ?? message.model, tokens: i }]
      : [],
  );
  const parts = attempts.length > 0 ? attempts : [{ model: message.model, tokens: message.usage }];
  const usage: AnswerUsage = {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
  };
  let costUsd = 0;
  for (const { model, tokens } of parts) {
    usage.inputTokens += tokens.input_tokens + (tokens.cache_creation_input_tokens ?? 0);
    usage.cacheWriteTokens += tokens.cache_creation_input_tokens ?? 0;
    usage.cacheReadTokens += tokens.cache_read_input_tokens ?? 0;
    usage.outputTokens += tokens.output_tokens;
    costUsd += priceOf(model, tokens, geo);
  }
  return { usage, costUsd };
}

export function addUsage(a: AnswerUsage, b: AnswerUsage): AnswerUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    outputTokens: a.outputTokens + b.outputTokens,
  };
}
