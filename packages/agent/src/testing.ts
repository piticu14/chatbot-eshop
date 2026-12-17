import type Anthropic from '@anthropic-ai/sdk';
import type { ClaudeClient } from './claude-model.ts';
import type { ProductInfo, ShopTools } from './shop-tools.ts';

/**
 * Test support, imported as `@eshop-chat/agent/testing`.
 *
 * A scripted stand-in for the Anthropic client: each call to `stream()` plays the next scripted
 * reply as stream events and records the request. No network, no cost.
 */
export interface ScriptedReply {
  text?: string;
  tools?: { name: string; input: unknown }[];
  stop?: Anthropic.Beta.BetaStopReason;
  model?: string;
  usage?: Partial<Anthropic.Beta.BetaUsage>;
}

export function scriptedClient(replies: ScriptedReply[]) {
  const requests: Anthropic.Beta.MessageCreateParamsStreaming[] = [];
  let n = 0;
  const client: ClaudeClient = {
    beta: {
      messages: {
        stream(params, options) {
          // Copy: the loop appends to the same array after the call.
          requests.push(structuredClone({ ...params, messages: [...params.messages] }));
          const reply = replies[n++];
          if (!reply) throw new Error(`No scripted reply for call ${n}`);
          const content: Anthropic.Beta.BetaContentBlock[] = [];
          if (reply.text)
            content.push({ type: 'text', text: reply.text, citations: null } as never);
          for (const [i, t] of (reply.tools ?? []).entries()) {
            content.push({
              type: 'tool_use',
              id: `toolu_${n}_${i}`,
              name: t.name,
              input: t.input,
            } as never);
          }
          const message = {
            id: `msg_${n}`,
            type: 'message',
            role: 'assistant',
            model: reply.model ?? params.model,
            content,
            stop_reason: reply.stop ?? (reply.tools?.length ? 'tool_use' : 'end_turn'),
            stop_sequence: null,
            usage: {
              input_tokens: 1000,
              output_tokens: 100,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
              inference_geo: 'global',
              iterations: null,
              ...reply.usage,
            },
          } as unknown as Anthropic.Beta.BetaMessage;
          const words = reply.text?.match(/\S+\s*/g) ?? [];
          return {
            async *[Symbol.asyncIterator]() {
              for (const [i, t] of (reply.tools ?? []).entries()) {
                yield {
                  type: 'content_block_start',
                  index: i + 1,
                  content_block: {
                    type: 'tool_use',
                    id: `toolu_${n}_${i}`,
                    name: t.name,
                    input: {},
                  },
                } as Anthropic.Beta.BetaRawMessageStreamEvent;
              }
              for (const word of words) {
                if (options?.signal?.aborted) throw new Error('aborted');
                yield {
                  type: 'content_block_delta',
                  index: 0,
                  delta: { type: 'text_delta', text: word },
                } as Anthropic.Beta.BetaRawMessageStreamEvent;
              }
            },
            finalMessage: async () => message,
          };
        },
      },
    },
  };
  return { client, requests };
}

export const TRAIL: ProductInfo = {
  key: 'RB-TRX',
  externalId: 'RB-TRX-42',
  name: 'TrailCo Trail X WP',
  url: 'https://shop.example/p/trail-x?velikost=42',
  price: { amount: 2290, currency: 'CZK', vatIncluded: true },
  availability: 'in_stock',
  attributes: {},
  sizes: { inStock: ['42'], notInStock: ['44'] },
  relevance: 0.9,
};

const { sizes: _, ...unsized } = TRAIL;
export const ROAD: ProductInfo = {
  ...unsized,
  key: 'RB-ROAD',
  externalId: 'RB-ROAD',
  name: 'RunLab Road 2',
  url: 'https://shop.example/p/road-2',
  relevance: 0.8,
};

export function fakeTools(
  overrides: Partial<ShopTools> = {},
): ShopTools & { calls: { tool: string; input: unknown }[] } {
  const calls: { tool: string; input: unknown }[] = [];
  return {
    calls,
    capabilities: ['products', 'pages'],
    async searchProducts(input) {
      calls.push({ tool: 'searchProducts', input });
      return { matches: [TRAIL, ROAD], alternatives: [] };
    },
    async getProduct(externalId) {
      calls.push({ tool: 'getProduct', input: externalId });
      return externalId === TRAIL.key ? TRAIL : undefined;
    },
    async searchPages(query) {
      calls.push({ tool: 'searchPages', input: query });
      return [
        {
          id: 'payment',
          title: 'Platba',
          url: 'https://shop.example/platba',
          text: 'Dobírka 39 Kč.',
          relevance: 0.95,
        },
      ];
    },
    ...overrides,
  };
}
