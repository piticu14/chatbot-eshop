import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  type AnswerModel,
  type AnswerReport,
  createAnthropicClient,
  createClaudeModel,
  type OrderStatusResult,
  type PageInfo,
  PROMPT_VERSION,
  type Prefetched,
  type ProductInfo,
} from '@eshop-chat/agent';
import { type OrderLookup, signCustomer } from '@eshop-chat/connectors';
import type { CanonicalOrder, EvalCase, EvalRunRecord, EvalSource } from '@eshop-chat/contracts';
import { connectDatabase, createSecretBox } from '@eshop-chat/db';
import { retrievalFromEnv } from '@eshop-chat/retrieval';
import { createApp } from 'api/src/app.ts';
import type { RateLimiter } from 'api/src/rate-limit.ts';
import { createVisitorTokens } from 'api/src/visitor-token.ts';
import type { Shop } from '../shop.ts';

/**
 * Track B runner (guide B-09, minimal version for B-07's "Done when"): sends each case through the
 * real chat API (`createApp`: session, visitor token, rate-limit-free, SSE stream) in this process,
 * against the local Postgres and Qdrant of `pnpm demo:sync`, with the real Claude model. Running
 * in-process lets it record what the tools returned (the "sources" the scorer grounds against)
 * without an endpoint that would expose them.
 *
 * Product and page URLs in Track B point at the local demo shop; the scorer and the judge know the
 * fixture's origin, so the answer's links are rewritten to it.
 */
export const DEMO_SITE_KEY = 'pk_live_demo_local';
export const DEMO_ORIGIN = 'http://127.0.0.1:5173';
/** The demo shop's site secret (packages/db/src/seed.ts): signs `order_verified` customers. */
const DEMO_SITE_SECRET = 'ssk_demo_local_only_not_a_secret';
/** Sites seeded for Track B (others, like `demo-b`, are skipped). */
const SITE_KEYS: Record<string, string> = { demo: DEMO_SITE_KEY };

interface FixtureOrder {
  number: string;
  customerId: string;
  email: string;
  order: CanonicalOrder;
}
/**
 * The demo shop's order-lookup webhook, in this process: the same answers as the demo server's
 * (apps/widget/demo/server.ts) from evals/fixtures/demo-shop/orders.json, so a run needs no demo
 * server. Signing and the HTTP call are covered by the connector and API tests.
 */
function fixtureOrderLookup(): OrderLookup {
  const orders: FixtureOrder[] = JSON.parse(
    readFileSync(new URL('../../fixtures/demo-shop/orders.json', import.meta.url), 'utf8'),
  ).orders;
  return async ({ secret, orderNumber, proof }) => {
    if (secret !== DEMO_SITE_SECRET) throw new Error('the demo site has another secret');
    const found = orders.find(
      (o) =>
        o.number === orderNumber &&
        ('customerId' in proof
          ? o.customerId === proof.customerId
          : o.email.toLowerCase() === proof.email.trim().toLowerCase()),
    );
    return found?.order ?? null;
  };
}

export type ModelChoice = 'auto' | 'haiku' | 'sonnet';
const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';

export function runnable(c: EvalCase): string | undefined {
  if (!SITE_KEYS[c.site]) return `site ${c.site} is not seeded in Track B`;
  return undefined;
}

interface Recorded {
  products: ProductInfo[];
  pages: PageInfo[];
  orders: OrderStatusResult[];
  report?: AnswerReport;
}

export async function createApiTarget(
  env: Record<string, string | undefined>,
  choice: ModelChoice,
) {
  const required = (name: string) => {
    const v = env[name];
    if (!v) throw new Error(`Set ${name} in the root .env`);
    return v;
  };
  const retrieval = retrievalFromEnv(env);
  if (retrieval.fake || !retrieval.reranking) {
    throw new Error(
      'Evaluation needs Voyage embeddings and reranking (VOYAGE_API_KEY, RERANK_MODEL)',
    );
  }
  const database = await connectDatabase({ url: required('DATABASE_URL') });
  const pair = generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
    publicKeyEncoding: { type: 'spki', format: 'der' },
  });
  const tokens = await createVisitorTokens({
    privateKey: pair.privateKey.toString('base64'),
    publicKey: pair.publicKey.toString('base64'),
  });
  const claude = createClaudeModel({
    client: createAnthropicClient(required('ANTHROPIC_API_KEY')),
    models:
      choice === 'auto'
        ? { fast: env.ANTHROPIC_FAST_MODEL || HAIKU, strong: env.ANTHROPIC_MODEL || SONNET }
        : {
            fast: choice === 'haiku' ? HAIKU : SONNET,
            strong: choice === 'haiku' ? HAIKU : SONNET,
          },
    effort: 'low',
    inferenceGeo: env.ANTHROPIC_INFERENCE_GEO || 'global',
    // The production ceiling (apps/api config ANSWER_MAX_COST_USD), because it changes answers.
    maxCostUsd: 0.05,
  });

  let recorded: Recorded = { products: [], pages: [], orders: [] };
  // Records what the tools returned and the answer's report, then hands over to the real model.
  const model: AnswerModel = {
    name: claude.name,
    stream(request) {
      const context = request.context;
      if (!context) throw new Error('no context: the app was built without a search index');
      const tools = context.tools;
      // The search before the first step (B-08): the judge must see what it passed on, too.
      let prefetched: Prefetched | undefined;
      const prefetch = context.prefetch && {
        activity: context.prefetch.activity,
        result: context.prefetch.result.then((found) => {
          prefetched = found;
          return found;
        }),
      };
      return claude.stream({
        ...request,
        context: {
          ...context,
          prefetch,
          tools: {
            capabilities: tools.capabilities,
            async searchProducts(input, signal) {
              const r = await tools.searchProducts(input, signal);
              recorded.products.push(...r.matches, ...r.alternatives);
              return r;
            },
            async getProduct(id, signal) {
              const p = await tools.getProduct(id, signal);
              if (p) recorded.products.push(p);
              return p;
            },
            async searchPages(query, signal) {
              const pages = await tools.searchPages(query, signal);
              recorded.pages.push(...pages);
              return pages;
            },
            ...(tools.getOrderStatus && {
              getOrderStatus: async (input, signal) => {
                const result = await tools.getOrderStatus?.(input, signal);
                if (!result) throw new Error('getOrderStatus vanished');
                recorded.orders.push(result);
                return result;
              },
            }),
          },
        },
        onReport(report) {
          if (report.prefetch?.used && prefetched) {
            recorded.products.push(...prefetched.products);
            recorded.pages.push(...prefetched.pages);
          }
          recorded.report = report;
          request.onReport?.(report);
        },
      });
    },
  };

  const noLimits: RateLimiter = {
    hit: async () => undefined,
    count: async () => 0,
    peek: async () => 0,
    mark: async () => undefined,
    isMarked: async () => false,
  };
  const app = createApp({
    config: {
      TRUSTED_PROXY_HOPS: 0,
      RATE_LIMIT_SESSIONS_PER_IP: 1e6,
      RATE_LIMIT_MESSAGES_PER_VISITOR: 1e6,
      RATE_LIMIT_MESSAGES_PER_IP: 1e6,
      RATE_LIMIT_MESSAGES_PER_TENANT: 1e6,
      RATE_LIMIT_PUSH_PER_SITE: 1e6,
      RATE_LIMIT_PUSH_PER_IP: 1e6,
      // The evaluation must not be stopped by the demo shop's budget; the per-answer ceiling is
      // the production value, because it changes answers.
      DEFAULT_TENANT_MONTHLY_BUDGET_USD: 1e6,
      ANSWER_MAX_COST_USD: 0.05,
      ANSWER_TIMEOUT_MS: 45_000,
      RATE_LIMIT_MESSAGES_PER_VISITOR_DAY: 1e6,
      RATE_LIMIT_MESSAGES_PER_IP_DAY: 1e6,
      CHALLENGE_SESSIONS_PER_IP_HOUR: 1e6,
      CHALLENGE_MESSAGES_PER_IP_DAY: 1e6,
      RATE_LIMIT_ORDER_LOOKUPS_PER_VISITOR_HOUR: 1e6,
      RATE_LIMIT_ORDER_LOOKUPS_PER_SITE_HOUR: 1e6,
    },
    database,
    rateLimiter: noLimits,
    tokens,
    model,
    searchIndex: retrieval.index,
    orders: {
      secrets: createSecretBox(required('SECRETS_ENCRYPTION_KEY')),
      lookup: fixtureOrderLookup(),
    },
  });

  const post = (path: string, body: object, token?: string) =>
    app.fetch(
      new Request(`http://eval.local${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: DEMO_ORIGIN,
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      }),
      // What @hono/node-server passes: the client IP comes from the socket (rate-limit keys).
      { incoming: { socket: { remoteAddress: '127.0.0.1', remoteFamily: 'IPv4', remotePort: 0 } } },
    );

  /** Sends one message and reads the SSE stream as it arrives, for time to first token. */
  async function ask(token: string, text: string, conversationId: string | undefined) {
    const started = performance.now();
    const response = await post('/v1/chat/messages', { text, conversationId }, token);
    if (!response.ok || !response.body) {
      throw new Error(`API ${response.status}: ${(await response.text()).slice(0, 300)}`);
    }
    let answer = '';
    let ttftMs: number | null = null;
    let firstActivityMs: number | null = null;
    let conversation = conversationId;
    let buffer = '';
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let end = buffer.indexOf('\n\n');
      while (end >= 0) {
        const data = buffer.slice(0, end).replace(/^data: /, '');
        buffer = buffer.slice(end + 2);
        end = buffer.indexOf('\n\n');
        if (data === '[DONE]') continue;
        const part = JSON.parse(data) as Record<string, unknown>;
        if (part.type === 'start') {
          conversation = (part.messageMetadata as { conversationId: string }).conversationId;
        } else if (part.type === 'text-delta') {
          ttftMs ??= Math.round(performance.now() - started);
          firstActivityMs ??= ttftMs;
          answer += part.delta as string;
        } else if (part.type === 'data-status') {
          firstActivityMs ??= Math.round(performance.now() - started);
        } else if (part.type === 'error') {
          throw new Error(`stream error: ${String(part.errorText)}`);
        }
      }
    }
    return {
      answer,
      conversationId: conversation,
      ttftMs,
      firstActivityMs,
      latencyMs: Math.round(performance.now() - started),
    };
  }

  return {
    async runCase(c: EvalCase, shop: Shop, runId: string): Promise<EvalRunRecord> {
      const base = {
        caseId: c.id,
        target: 'api' as const,
        promptVersion: PROMPT_VERSION,
        ranAt: new Date().toISOString(),
      };
      const earlierTurns: EvalRunRecord['earlierTurns'] = [];
      try {
        const siteKey = SITE_KEYS[c.site];
        if (!siteKey) throw new Error(`site ${c.site} is not seeded`);
        // A customer signed in on the shop: signed as the shop's server would (B-10).
        const issuedAt = Math.floor(Date.now() / 1000);
        const customer = c.customer && {
          id: c.customer.id,
          issuedAt,
          signature: signCustomer(DEMO_SITE_SECRET, c.customer.id, issuedAt),
        };
        const session = await post('/v1/chat/sessions', { siteKey, customer });
        if (session.status === 403 && customer) {
          throw new Error(
            'customer refused: seed the demo shop with SECRETS_ENCRYPTION_KEY set (pnpm demo:sync)',
          );
        }
        if (session.status !== 201) throw new Error(`session ${session.status}`);
        const { token } = (await session.json()) as { token: string };
        let conversationId: string | undefined;
        for (const h of c.history ?? []) {
          if (h.role !== 'user') continue;
          const turn = await ask(token, h.content, conversationId);
          conversationId = turn.conversationId;
          earlierTurns.push({ question: h.content, answer: toFixtureOrigin(turn.answer, shop) });
        }
        recorded = { products: [], pages: [], orders: [] };
        const final = await ask(token, c.question, conversationId);
        const report = recorded.report;
        return {
          ...base,
          model: report?.model ?? 'unknown',
          earlierTurns,
          answer: toFixtureOrigin(final.answer, shop),
          sources: toSources(recorded, shop),
          usage: {
            inputTokens: (report?.usage.inputTokens ?? 0) + (report?.usage.cacheReadTokens ?? 0),
            outputTokens: report?.usage.outputTokens ?? 0,
            costUsd: report ? Number(report.costUsd.toFixed(6)) : null,
            ttftMs: final.ttftMs,
            firstActivityMs: final.firstActivityMs,
            latencyMs: final.latencyMs,
          },
        };
      } catch (err) {
        return {
          ...base,
          model: 'unknown',
          earlierTurns,
          answer: '',
          sources: [],
          usage: { inputTokens: 0, outputTokens: 0, costUsd: null, ttftMs: null, latencyMs: 0 },
          error: `${runId}: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    },
    /** The last answer's routing and tool calls, for the console log. */
    lastReport: () => recorded.report,
    close: () => database.close(),
  };
}

const toFixtureOrigin = (text: string, shop: Shop) => text.replaceAll(DEMO_ORIGIN, shop.origin);

function toSources(recorded: Recorded, shop: Shop): EvalSource[] {
  const pageIdByPath = new Map(shop.pages.map((p) => [p.path, p.id]));
  const products = new Map<string, EvalSource>();
  for (const p of recorded.products) {
    products.set(p.key, {
      key: p.key,
      title: p.name,
      score: p.relevance ?? null,
      // What the model got from the tool, so the judge can check groundedness.
      content: [
        p.name,
        `URL: ${toFixtureOrigin(p.url, shop)}`,
        `Cena: ${p.price.amount} ${p.price.currency}${p.price.vatIncluded ? ' (včetně DPH)' : ''}`,
        p.originalPrice && `Původní cena: ${p.originalPrice.amount} ${p.originalPrice.currency}`,
        `Dostupnost: ${p.availability}`,
        p.availableFrom && `Předobjednávka od ${p.availableFrom}`,
        p.deliveryDays !== undefined && `Expedice do ${p.deliveryDays} dnů`,
        p.sizes && `Velikosti skladem: ${p.sizes.inStock.join(', ') || '–'}`,
        p.sizes && `Velikosti nedostupné: ${p.sizes.notInStock.join(', ') || '–'}`,
        ...Object.entries(p.attributes).map(([k, v]) => `${k}: ${v}`),
        p.notMatching?.length && `Nesplňuje: ${p.notMatching.join('; ')}`,
        p.description,
      ]
        .filter(Boolean)
        .join('\n'),
    });
  }
  const pages = recorded.pages.map((p): EvalSource => {
    const id = pageIdByPath.get(new URL(p.url).pathname.replace(/\/+$/, '') || '/');
    return {
      ...(id ? { key: `page:${id}` } : {}),
      title: p.title,
      score: p.relevance ?? null,
      content: `URL: ${toFixtureOrigin(p.url, shop)}\n${p.text}`,
    };
  });
  // What get_order_status returned (B-10): the judge checks order facts against it.
  const orders = recorded.orders.map(
    (o): EvalSource => ({
      title: `get_order_status: ${o.kind}`,
      score: null,
      content: JSON.stringify(o),
    }),
  );
  return [...products.values(), ...pages, ...orders];
}
