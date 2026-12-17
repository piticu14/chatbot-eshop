import Anthropic from '@anthropic-ai/sdk';
import type {
  AnswerModel,
  AnswerReport,
  AnswerRequest,
  AnswerUsage,
  ToolCallRecord,
} from './answer.ts';
import { addUsage, measure } from './cost.ts';
import { toMessages } from './history.ts';
import { type PostCheck, postCheck } from './post-check.ts';
import { languageReminder, RULES, shopBlock } from './prompt.ts';
import { escalation, initialRoute, type Tier } from './routing.ts';
import type { PageInfo, ProductInfo } from './shop-tools.ts';
import { runTool, type ToolFindings, toolDefinitions } from './tools.ts';

/**
 * Answers with Claude through the official SDK and our own streaming tool loop (guide B-07,
 * deviations.md 2026-12-17): the loop is where routing, the tool limit, logging and cost sit.
 */
export const MAX_TOOL_ROUNDS = 5;
const MAX_TOKENS = 4096;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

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
      let refusalRetried = false;
      let completed = false;
      let check: PostCheck = { cards: [], pages: [], unverifiedLinks: [], sources: [] };

      try {
        while (true) {
          const model = models[tier];
          const strong = tier === 'strong';
          const params: Anthropic.Beta.MessageCreateParamsStreaming = {
            model,
            max_tokens: MAX_TOKENS,
            stream: true,
            system,
            messages,
            ...(tools.length
              ? {
                  tools,
                  // After the last allowed round, the model must answer with what it has.
                  ...(toolRounds >= MAX_TOOL_ROUNDS
                    ? { tool_choice: { type: 'none' as const } }
                    : {}),
                }
              : {}),
            output_config: { effort: options.effort },
            inference_geo: options.inferenceGeo,
            cache_control: { type: 'ephemeral' },
            // Sonnet 5.5 can hand a refused request to the model the API picks; Haiku 5.5 cannot.
            ...(strong ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
          };
          const stream = client.beta.messages.stream(params, { signal });
          let streamedThisRound = false;
          for await (const event of stream) {
            if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
              // Text before a tool call and the answer after it are separate paragraphs.
              const text =
                !streamedThisRound && answer ? `\n\n${event.delta.text}` : event.delta.text;
              streamedThisRound = true;
              answer += text;
              yield { type: 'text', text };
            }
          }
          const message = await stream.finalMessage();
          const measured = measure(message);
          usage = addUsage(usage, measured.usage);
          costUsd += measured.costUsd;
          inferenceGeo = message.usage.inference_geo ?? inferenceGeo;
          stopReason = message.stop_reason;
          lastModel = message.model;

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
          const outcomes = await Promise.all(
            calls.map((call) => runTool(call, context.tools, signal)),
          );
          const findings: ToolFindings[] = [];
          for (const o of outcomes) {
            toolCalls.push(o.record);
            products.push(...o.findings.products);
            pages.push(...o.findings.pages);
            findings.push(o.findings);
          }
          // All results in one user message, so the model keeps making parallel calls.
          messages.push({ role: 'user', content: outcomes.map((o) => o.result) });
          // Tool results are often in another language than the shopper's: repeat the rule (q021).
          messages.push({ role: 'system', content: languageReminder(question) });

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
        check = postCheck(answer, products, pages, { shopUrl: context.shop.url });
        if (check.unverifiedLinks.length > 0) {
          console.warn(
            'Answer links to sources no tool returned:',
            check.unverifiedLinks.join(' '),
          );
        }
        request.onReport?.({
          model: lastModel,
          route,
          usage,
          costUsd,
          inferenceGeo,
          toolCalls,
          toolRounds,
          stopReason,
          unverifiedLinks: check.unverifiedLinks,
          sources: completed ? check.sources : [],
        });
      }
      if (signal.aborted) return;
      if (check.cards.length) yield { type: 'products', products: check.cards };
      for (const source of check.pages) yield { type: 'source', source };
    },
  };
}
