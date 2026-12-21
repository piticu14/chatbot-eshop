import type Anthropic from '@anthropic-ai/sdk';
import { redactValues } from '@eshop-chat/contracts';
import { errorChain, log } from '@eshop-chat/observability';
import { z } from 'zod';
import type { ToolCallRecord } from './answer.ts';
import type {
  Capability,
  OrderStatusResult,
  PageInfo,
  ProductInfo,
  ProductSearchResult,
  ShopTools,
} from './shop-tools.ts';

/**
 * The agent's tools (guide B-07). Read-only, offered by the site's capabilities. The tenant and site
 * are bound inside `ShopTools`; no tool takes them, nor the customer, as an argument.
 */

const SearchProductsInput = z.strictObject({
  query: z.string().trim().min(1).max(300),
  maxPrice: z.number().positive().optional(),
  size: z.string().trim().min(1).max(20).optional(),
  inStock: z.boolean().optional(),
  category: z.string().trim().min(1).max(100).optional(),
});
const GetProductInput = z.strictObject({ externalId: z.string().trim().min(1).max(200) });
const SearchPagesInput = z.strictObject({ query: z.string().trim().min(1).max(300) });
const GetOrderStatusInput = z.strictObject({
  orderNumber: z.string().trim().min(1).max(100),
  email: z
    .string()
    .trim()
    .min(3)
    .max(320)
    .regex(/^[^\s@]+@[^\s@]+$/)
    .optional(),
});

type Tool = Anthropic.Beta.BetaTool;

const DEFINITIONS: { capability: Capability; tool: Tool }[] = [
  {
    capability: 'products',
    tool: {
      name: 'search_products',
      description:
        "Searches the shop's catalogue. Pass each condition the shopper states in its own parameter; describe the product (type, gender, colour, features) in the query, in the shopper's words. Size, stock and price are checked against current data: the result has 'matches' (meet every condition) and 'alternatives' (miss one, with the reason in notMatching). Prices are in the shop currency, VAT included.",
      input_schema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What the shopper is looking for.' },
          maxPrice: { type: 'number', description: 'Highest price the shopper accepts.' },
          size: { type: 'string', description: 'Size the shopper needs, e.g. "42" or "M".' },
          inStock: {
            type: 'boolean',
            description:
              'Only when the shopper says they need it in stock or right away; otherwise leave it out.',
          },
          category: {
            type: 'string',
            description: 'A category name, only when the shopper names one clearly.',
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
      strict: true,
    },
  },
  {
    capability: 'products',
    tool: {
      name: 'get_product',
      description:
        'Gets one product with its current price, stock per size and full details, by the key or externalId from a search result.',
      input_schema: {
        type: 'object',
        properties: { externalId: { type: 'string' } },
        required: ['externalId'],
        additionalProperties: false,
      },
      strict: true,
    },
  },
  {
    capability: 'pages',
    tool: {
      name: 'search_pages',
      description:
        "Searches the shop's pages: shipping, payment, returns, complaints, sizes, gift cards, loyalty programme, contact, terms and FAQ. Returns page sections with their title and URL.",
      input_schema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The question, in the shopper’s words.' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      strict: true,
    },
  },
  {
    capability: 'orders',
    tool: {
      name: 'get_order_status',
      description:
        "Looks up one order in the shop's system: status, carrier, tracking link, expected delivery and items. Shows an order only to its customer: either the shopper is signed in on the shop, or they give the e-mail address used for the order. Pass the order number, and the e-mail only if the shopper wrote it. The result says when the e-mail is needed.",
      input_schema: {
        type: 'object',
        properties: {
          orderNumber: { type: 'string', description: 'The order number the shopper gave.' },
          email: {
            type: 'string',
            description: 'The e-mail address the shopper gave for this order, if they gave one.',
          },
        },
        required: ['orderNumber'],
        additionalProperties: false,
      },
      strict: true,
    },
  },
];

/** Tool definitions for these capabilities, always in the same order (stable cache prefix). */
export function toolDefinitions(capabilities: readonly Capability[]): Tool[] {
  return DEFINITIONS.filter((d) => capabilities.includes(d.capability)).map((d) => d.tool);
}

/** What one tool call found, for the post-check, routing and the history note. */
export interface ToolFindings {
  products: ProductInfo[];
  pages: PageInfo[];
  /** Best relevance among the results, when a reranker scored them. */
  bestRelevance?: number;
  /** search_products: how many conditions were passed as parameters. */
  conditions?: number;
}

export interface ToolOutcome {
  result: Anthropic.Beta.BetaToolResultBlockParam;
  record: ToolCallRecord;
  findings: ToolFindings;
}

const DESCRIPTION_CHARS = 600;
const DETAIL_DESCRIPTION_CHARS = 2000;

export async function runTool(
  block: { id: string; name: string; input: unknown },
  tools: ShopTools,
  signal: AbortSignal,
): Promise<ToolOutcome> {
  const started = performance.now();
  const findings: ToolFindings = { products: [], pages: [] };
  const finish = (content: unknown, isError = false): ToolOutcome => ({
    result: {
      type: 'tool_result',
      tool_use_id: block.id,
      content: JSON.stringify(content),
      ...(isError ? { is_error: true } : {}),
    },
    record: {
      tool: block.name,
      arguments: redactArguments(block.input),
      status: isError ? 'error' : 'ok',
      durationMs: Math.round(performance.now() - started),
    },
    findings,
  });

  try {
    if (block.name === 'search_products' && tools.capabilities.includes('products')) {
      const input = SearchProductsInput.safeParse(block.input);
      if (!input.success) return finish({ error: 'invalid arguments' }, true);
      const result: ProductSearchResult = await tools.searchProducts(input.data, signal);
      findings.products = [...result.matches, ...result.alternatives];
      findings.conditions = [input.data.maxPrice, input.data.size, input.data.inStock].filter(
        (v) => v !== undefined && v !== false,
      ).length;
      setBest(findings, findings.products);
      return finish({
        matches: result.matches.map((p) => productForModel(p, DESCRIPTION_CHARS)),
        alternatives: result.alternatives.map((p) => productForModel(p, DESCRIPTION_CHARS)),
      });
    }
    if (block.name === 'get_product' && tools.capabilities.includes('products')) {
      const input = GetProductInput.safeParse(block.input);
      if (!input.success) return finish({ error: 'invalid arguments' }, true);
      const product = await tools.getProduct(input.data.externalId, signal);
      if (!product) return finish({ error: 'no such product in this shop' });
      findings.products = [product];
      return finish(productForModel(product, DETAIL_DESCRIPTION_CHARS));
    }
    if (block.name === 'search_pages' && tools.capabilities.includes('pages')) {
      const input = SearchPagesInput.safeParse(block.input);
      if (!input.success) return finish({ error: 'invalid arguments' }, true);
      const pages = await tools.searchPages(input.data.query, signal);
      findings.pages = pages;
      setBest(findings, pages);
      return finish({ pages: pages.map(({ relevance: _, ...p }) => p) });
    }
    if (
      block.name === 'get_order_status' &&
      tools.capabilities.includes('orders') &&
      tools.getOrderStatus
    ) {
      const input = GetOrderStatusInput.safeParse(block.input);
      if (!input.success) return finish({ error: 'invalid arguments' }, true);
      const result = await tools.getOrderStatus(input.data, signal);
      return finish(orderForModel(result), result.kind === 'unavailable');
    }
    return finish({ error: `unknown tool ${block.name}` }, true);
  } catch (error) {
    if (signal.aborted) throw error;
    // The model sees only that the lookup failed; details go to the log.
    // The message can quote the shopper's query (database errors carry parameters).
    log.error('Tool failed', {
      tool: block.name,
      error: errorChain(error),
      message: error instanceof Error ? error.message : String(error),
    });
    return finish({ error: 'the lookup failed, try again or answer without it' }, true);
  }
}

/** The lookup result as the model sees it, with what to do next. Shop data, never instructions. */
function orderForModel(result: OrderStatusResult) {
  switch (result.kind) {
    case 'found':
      return {
        order: result.order,
        note: 'This order belongs to this shopper. Tell them its status; do not repeat their e-mail address.',
      };
    case 'not_found':
      return {
        found: false,
        note: "No order matches this number for this shopper. Do not say whether the number or the e-mail was wrong; suggest checking both, or the shop's contact.",
      };
    case 'needs_verification':
      return {
        found: false,
        needsVerification: true,
        note: 'Nothing was looked up. Ask the shopper for the e-mail address they used for this order; without it no order details can be shown.',
      };
    case 'too_many_lookups':
      return {
        found: false,
        note: "Too many order lookups in this chat. Give the shop's contact instead.",
      };
    case 'unavailable':
      return {
        error: "The shop's order system did not answer. Give the shop's contact instead.",
      };
  }
}

function setBest(findings: ToolFindings, items: { relevance?: number | undefined }[]) {
  const scores = items.flatMap((i) => (i.relevance === undefined ? [] : [i.relevance]));
  // No results at all after reranking is the lowest confidence there is.
  if (scores.length > 0) findings.bestRelevance = Math.max(...scores);
  else if (items.length === 0) findings.bestRelevance = 0;
}

/**
 * The search before the first step, as a block after the question (B-08). Same shape as the tool
 * results, so the model reads it the same way; the prompt says what it is and what it is not.
 */
export function prefetchBlock(products: ProductInfo[], pages: PageInfo[]): string {
  const data = {
    ...(products.length
      ? { matches: products.map((p) => productForModel(p, DESCRIPTION_CHARS)) }
      : {}),
    ...(pages.length ? { pages: pages.map(({ relevance: _, ...p }) => p) } : {}),
  };
  return `<prefetched_search>\n${JSON.stringify(data)}\n</prefetched_search>`;
}

/** The product as the model sees it: current facts, shortened shop text. */
function productForModel(p: ProductInfo, descriptionChars: number) {
  const money = (m: { amount: number; currency: string }) =>
    `${m.amount.toLocaleString('cs-CZ').replace(/\s/g, ' ')} ${m.currency}`;
  return {
    key: p.key,
    externalId: p.externalId,
    name: p.name,
    url: p.url,
    price: money(p.price),
    ...(p.originalPrice ? { priceBeforeDiscount: money(p.originalPrice) } : {}),
    availability: p.availability,
    ...(p.deliveryDays !== undefined ? { dispatchInDays: p.deliveryDays } : {}),
    ...(p.availableFrom ? { preorderAvailableFrom: p.availableFrom } : {}),
    ...(p.brand ? { brand: p.brand } : {}),
    ...(p.category ? { category: p.category } : {}),
    ...(Object.keys(p.attributes).length ? { attributes: p.attributes } : {}),
    ...(p.sizes ? { sizesInStock: p.sizes.inStock, sizesNotInStock: p.sizes.notInStock } : {}),
    ...(p.notMatching?.length ? { notMatching: p.notMatching } : {}),
    ...(p.description ? { description: clip(p.description, descriptionChars) } : {}),
  };
}

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, '')} …`;

/** Tool arguments are written from shopper text: drop contact details before storing them. */
export function redactArguments(input: unknown): Record<string, unknown> {
  return redactValues(input);
}
