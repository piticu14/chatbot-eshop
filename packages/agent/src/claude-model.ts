import Anthropic from '@anthropic-ai/sdk';
import {
  ATTR,
  errorChain,
  failObservation,
  inObservation,
  log,
  setBodies,
  setGenerationUsage,
  setMetadata,
  startObservation,
} from '@eshop-chat/observability';
import type {
  Activity,
  AnswerModel,
  AnswerReport,
  AnswerRequest,
  AnswerUsage,
  ToolCallRecord,
} from './answer.ts';
import { addUsage, measure, nextCallCost } from './cost.ts';
import { toMessages } from './history.ts';
import { type PostCheck, postCheck } from './post-check.ts';
import { awaitPrefetch } from './prefetch.ts';
import { languageReminder, RULES, shopBlock } from './prompt.ts';
import { escalation, initialRoute, type Tier } from './routing.ts';
import type { PageInfo, ProductInfo } from './shop-tools.ts';
import { prefetchBlock, runTool, type ToolFindings, toolDefinitions } from './tools.ts';

/**
 * Answers with Claude through the official SDK and our own streaming tool loop (guide B-07,
 * deviations.md 2026-12-17): the loop is where routing, the tool limit, logging and cost sit.
 */
/** Tool calls per answer (guide B-08), counted across rounds, parallel calls included. */
export const MAX_TOOL_CALLS = 5;
/** Output tokens per request. Answers average 375 (B-07 run); a cap stops essay-writing misuse. */
export const MAX_TOKENS = 1500;
/** A final step cut short by the cost ceiling still gets this many output tokens. */
export const FINAL_MIN_TOKENS = 400;
/** Rough characters per token of JSON tool results, on the safe side (Czech text, JSON keys). */
const CHARS_PER_TOKEN = 3;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

const ACTIVITY: Record<string, Activity> = {
  search_products: 'searching_products',
  get_product: 'checking_product',
  search_pages: 'searching_pages',
};

/** The part of the SDK client the loop uses, so tests can pass a scripted fake. */
export interface ClaudeClient {
  beta: {
    messages: {
      stream(
        params: Anthropic.Beta.MessageCreateParamsStreaming,
        options?: { signal?: AbortSignal },
      ): AsyncIterable<Anthropic.Beta.BetaRawMessageStreamEvent> & {
        finalMessage(): Promise<Anthropic.Beta.BetaMessage>;
      };
    };
  };
}

export interface ClaudeModelOptions {
  client: ClaudeClient;
  models: Record<Tier, string>;
  effort: 'low' | 'medium' | 'high';
  /** `global` (ADR 0004) or `us` (1.1× price). */
  inferenceGeo: string;
  /**
   * Cost ceiling per answer in USD (B-08). Before every request after the first, the loop estimates
   * its cost; when a full step no longer fits, that request must answer without tools and with
   * fewer output tokens. A cache miss can still push the final step over: that is reported.
   */
  maxCostUsd?: number;
}

/** The real client. Retries 429 and 5xx twice (SDK default). */
export function createAnthropicClient(apiKey: string): ClaudeClient {
  return new Anthropic({ apiKey });
}

export function createClaudeModel(options: ClaudeModelOptions): AnswerModel {
  const { client, models } = options;
  return {
    name: 'claude',
    async *stream(request: AnswerRequest) {
      const { context, signal, turns } = request;
      if (!context) throw new Error('The Claude model needs the shop context');
      const question = turns.at(-1)?.text ?? '';
      const first = initialRoute(question, context.shopperTurns);
      let tier: Tier = first.tier;
      const route: AnswerReport['route'] = [{ model: models[tier], reason: first.reason }];

      const tools = toolDefinitions(context.tools.capabilities);
      // Breakpoints: tools + rules (same for every shop with these capabilities), then the shop block.
      // The top-level automatic breakpoint caches the growing conversation within the tool loop.
      const system: Anthropic.Beta.BetaTextBlockParam[] = [
        { type: 'text', text: RULES, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: shopBlock(context.shop), cache_control: { type: 'ephemeral' } },
      ];
      const messages = toMessages(turns);

      let usage: AnswerUsage = {
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
      };
      let costUsd = 0;
      let inferenceGeo: string | null = null;
      let stopReason: string | null = null;
      let lastModel = models[tier];
      const toolCalls: ToolCallRecord[] = [];
      const products: ProductInfo[] = [];
      const pages: PageInfo[] = [];
      let answer = '';
      let toolRounds = 0;
      let toolCallsUsed = 0;
      const limits = new Set<string>();
      // What the next request will cost: the last request's prompt is cached for the same model.
      let cachedTokens = 0;
      let newTokens = 0;
      let cachedFor: string | undefined;
      let prefetchReport: AnswerReport['prefetch'] = null;
      let refusalRetried = false;
      let completed = false;
      let check: PostCheck = {
        cards: [],
        pages: [],
        unverifiedLinks: [],
        mismatchedLinks: [],
        sources: [],
      };

      try {
        if (context.prefetch) {
          // The shopper sees the search start at once, as with a tool call.
          yield { type: 'status', activity: context.prefetch.activity };
          const found = await awaitPrefetch(context.prefetch.result);
          if (signal.aborted) return;
          prefetchReport = {
            products: found?.products.length ?? 0,
            pages: found?.pages.length ?? 0,
            durationMs: found?.durationMs ?? null,
            used: !!found && found.products.length + found.pages.length > 0,
          };
          if (found) toolCalls.push(...found.records);
          if (found && prefetchReport.used) {
            products.push(...found.products);
            pages.push(...found.pages);
            addToQuestion(messages, prefetchBlock(found.products, found.pages));
          }
        }
        while (true) {
          const model = models[tier];
          const strong = tier === 'strong';
          let maxTokens = MAX_TOKENS;
          let final = false;
          if (toolCallsUsed >= MAX_TOOL_CALLS) {
            final = true;
            limits.add('tool_calls');
          }
          if (options.maxCostUsd !== undefined && cachedFor !== undefined) {
            const prompt =
              cachedFor === model
                ? { cachedTokens, newTokens }
                : { cachedTokens: 0, newTokens: cachedTokens + newTokens };
            const next = nextCallCost(model, prompt, options.inferenceGeo);
            const left = options.maxCostUsd - costUsd - next.inputUsd;
            if (left < MAX_TOKENS * next.outputUsdPerToken) {
              // No room for another full step: answer now with what the tools returned.
              final = true;
              limits.add('cost_ceiling');
              maxTokens = Math.min(
                MAX_TOKENS,
                Math.max(FINAL_MIN_TOKENS, Math.floor(left / next.outputUsdPerToken)),
              );
            }
          }
          const params: Anthropic.Beta.MessageCreateParamsStreaming = {
            model,
            max_tokens: maxTokens,
            stream: true,
            system,
            messages,
            ...(tools.length
              ? {
                  tools,
                  // After the last allowed call, the model must answer with what it has.
                  ...(final ? { tool_choice: { type: 'none' as const } } : {}),
                }
              : {}),
            output_config: { effort: options.effort },
            inference_geo: options.inferenceGeo,
            cache_control: { type: 'ephemeral' },
            // Sonnet 5.5 can hand a refused request to the model the API picks; Haiku 5.5 cannot.
            ...(strong ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
          };
          // One generation per request (B-11): model, usage, cost and the first token, never text.
          const generation = startObservation('claude.messages', 'generation', {
            [ATTR.model]: model,
            [ATTR.modelParameters]: JSON.stringify({
              max_tokens: maxTokens,
              effort: options.effort,
              tools: final ? 'none' : tools.length,
            }),
          });
          let streamedThisRound = false;
          let message: Anthropic.Beta.BetaMessage;
          let measured: ReturnType<typeof measure>;
          try {
            const stream = client.beta.messages.stream(params, { signal });
            let firstOutput = true;
            for await (const event of stream) {
              if (
                firstOutput &&
                (event.type === 'content_block_start' || event.type === 'content_block_delta')
              ) {
                firstOutput = false;
                generation.setAttribute(ATTR.completionStart, new Date().toISOString());
              }
              // The shopper sees what is being looked up as soon as the call starts, not after it.
              if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
                const activity = ACTIVITY[event.content_block.name];
                if (activity) yield { type: 'status', activity };
                continue;
              }
              if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
                // Text before a tool call and the answer after it are separate paragraphs.
                const text =
                  !streamedThisRound && answer ? `\n\n${event.delta.text}` : event.delta.text;
                streamedThisRound = true;
                answer += text;
                yield { type: 'text', text };
              }
            }
            message = await stream.finalMessage();
            measured = measure(message);
            setGenerationUsage(
              generation,
              {
                input: message.usage.input_tokens,
                cacheRead: message.usage.cache_read_input_tokens ?? 0,
                cacheWrite: message.usage.cache_creation_input_tokens ?? 0,
                output: message.usage.output_tokens,
              },
              measured.costUsd,
            );
            setMetadata(generation, {
              tier,
              stop_reason: message.stop_reason ?? 'none',
              response_model: message.model,
            });
            if (message.stop_reason === 'refusal')
              failObservation(generation, 'refusal', 'WARNING');
          } catch (error) {
            if (signal.aborted) setMetadata(generation, { cancelled: true });
            else failObservation(generation, errorChain(error));
            throw error;
          } finally {
            generation.end();
          }
          usage = addUsage(usage, measured.usage);
          costUsd += measured.costUsd;
          inferenceGeo = message.usage.inference_geo ?? inferenceGeo;
          stopReason = message.stop_reason;
          lastModel = message.model;
          // The automatic breakpoint cached this whole prompt for this model.
          cachedFor = model;
          cachedTokens =
            message.usage.input_tokens +
            (message.usage.cache_read_input_tokens ?? 0) +
            (message.usage.cache_creation_input_tokens ?? 0);
          newTokens = 0;

          if (message.stop_reason === 'refusal') {
            // Haiku has no server-side fallback: retry the step once on Sonnet, unless the shopper
            // has already seen part of this step.
            if (tier === 'fast' && !refusalRetried && !streamedThisRound) {
              refusalRetried = true;
              tier = 'strong';
              route.push({ model: models.strong, reason: 'refusal' });
              continue;
            }
            break;
          }
          const calls = message.content.filter(
            (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use',
          );
          // A tool input cut off at max_tokens can parse as a valid smaller object: never run it.
          if (message.stop_reason !== 'tool_use' || calls.length === 0) break;

          messages.push({ role: 'assistant', content: message.content });
          toolRounds++;
          // Calls over the limit are answered without running, so every tool_use has its result.
          const allowed = calls.slice(0, MAX_TOOL_CALLS - toolCallsUsed);
          const skipped = calls.slice(allowed.length);
          toolCallsUsed += allowed.length;
          if (skipped.length) limits.add('tool_calls');
          const outcomes = await Promise.all(
            allowed.map((call) =>
              inObservation(`tool.${call.name}`, 'tool', async (span) => {
                const outcome = await runTool(call, context.tools, signal);
                // Arguments are redacted (order numbers, e-mails); results are never traced.
                setBodies(span, { input: outcome.record.arguments });
                setMetadata(span, {
                  status: outcome.record.status,
                  duration_ms: outcome.record.durationMs,
                });
                if (outcome.record.status === 'error')
                  failObservation(span, 'tool_error', 'WARNING');
                return outcome;
              }),
            ),
          );
          const findings: ToolFindings[] = [];
          for (const o of outcomes) {
            toolCalls.push(o.record);
            products.push(...o.findings.products);
            pages.push(...o.findings.pages);
            findings.push(o.findings);
          }
          const results: Anthropic.Beta.BetaToolResultBlockParam[] = [
            ...outcomes.map((o) => o.result),
            ...skipped.map((call) => ({
              type: 'tool_result' as const,
              tool_use_id: call.id,
              content: JSON.stringify({ error: 'tool limit reached, answer with what you have' }),
              is_error: true,
            })),
          ];
          // All results in one user message, so the model keeps making parallel calls.
          messages.push({ role: 'user', content: results });
          // Tool results are often in another language than the shopper's: repeat the rule (q021).
          const reminder = languageReminder(question);
          messages.push({ role: 'system', content: reminder });
          newTokens =
            message.usage.output_tokens +
            Math.ceil((JSON.stringify(results).length + reminder.length) / CHARS_PER_TOKEN);

          if (tier === 'fast') {
            const reason = escalation(findings);
            if (reason) {
              tier = 'strong';
              route.push({ model: models.strong, reason });
            }
          }
        }
        completed = true;
      } finally {
        if (options.maxCostUsd !== undefined && costUsd > options.maxCostUsd) {
          limits.add('cost_ceiling_exceeded');
          log.warn('Answer cost over the ceiling', {
            costUsd: Number(costUsd.toFixed(4)),
            ceilingUsd: options.maxCostUsd,
            model: lastModel,
          });
        }
        check = postCheck(answer, products, pages, { shopUrl: context.shop.url });
        if (check.mismatchedLinks.length > 0) {
          log.warn('Answer links a product name to another product', {
            urls: check.mismatchedLinks.map((m) => m.url),
          });
        }
        if (check.unverifiedLinks.length > 0) {
          log.warn('Answer links to sources no tool returned', { urls: check.unverifiedLinks });
        }
        request.onReport?.({
          model: lastModel,
          route,
          usage,
          costUsd,
          inferenceGeo,
          toolCalls,
          toolRounds,
          limits: [...limits],
          prefetch: prefetchReport,
          stopReason,
          unverifiedLinks: check.unverifiedLinks,
          mismatchedLinks: check.mismatchedLinks,
          sources: completed ? check.sources : [],
        });
      }
      if (signal.aborted) return;
      if (check.cards.length) yield { type: 'products', products: check.cards };
      for (const source of check.pages) yield { type: 'source', source };
    },
  };
}

/** Adds a block to the shopper's latest message (the last user message before the reminder). */
function addToQuestion(messages: Anthropic.Beta.BetaMessageParam[], text: string): void {
  const question = messages.findLast((m) => m.role === 'user');
  if (!question) return;
  const blocks: Anthropic.Beta.BetaContentBlockParam[] =
    typeof question.content === 'string'
      ? [{ type: 'text', text: question.content }]
      : [...question.content];
  question.content = [...blocks, { type: 'text', text }];
}
