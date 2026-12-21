import {
  type AnswerModel,
  CAPABILITIES,
  type Capability,
  type Prefetch,
  startPrefetch,
} from '@eshop-chat/agent';
import {
  CreateSessionRequestSchema,
  FeedbackRequestSchema,
  SendMessageRequestSchema,
  type SessionResponse,
} from '@eshop-chat/contracts';
import { type Database, newVisitorId } from '@eshop-chat/db';
import {
  ATTR,
  addLogContext,
  errorChain,
  failObservation,
  log,
  sampleBodies,
  startTrace,
  type TraceScope,
  withLogContext,
  withTraceContext,
} from '@eshop-chat/observability';
import type { SearchIndex } from '@eshop-chat/retrieval';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { type RequestIdVariables, requestId } from 'hono/request-id';
import { streamAnswer } from './answer-stream.ts';
import type { GlobalSpend } from './budget.ts';
import type { ChallengeVerifier } from './challenge.ts';
import { clientIp, rateLimitKey } from './client-ip.ts';
import type { Config } from './config.ts';
import {
  assertAllowed,
  finishAnswer,
  loadPublicSite,
  setFeedback,
  startAnswer,
} from './conversations.ts';
import { ApiError, logError } from './errors.ts';
import { CLIENT_IP_HEADER } from './merchant/auth.ts';
import { createMerchantRoutes, type MerchantRoutesOptions } from './merchant/routes.ts';
import { customerRef, type OrderSupport, orderStatusLookup, verifiedCustomerId } from './orders.ts';
import { createPushRoutes } from './push.ts';
import { DAY_MS, HOUR_MS, type RateLimiter } from './rate-limit.ts';
import { readBody } from './read-body.ts';
import { createShopTools } from './shop-tools.ts';
import type { VisitorTokens } from './visitor-token.ts';

export interface AppDependencies {
  config: Pick<
    Config,
    | 'TRUSTED_PROXY_HOPS'
    | 'RATE_LIMIT_SESSIONS_PER_IP'
    | 'RATE_LIMIT_MESSAGES_PER_VISITOR'
    | 'RATE_LIMIT_MESSAGES_PER_IP'
    | 'RATE_LIMIT_MESSAGES_PER_TENANT'
    | 'RATE_LIMIT_PUSH_PER_SITE'
    | 'RATE_LIMIT_PUSH_PER_IP'
    | 'DEFAULT_TENANT_MONTHLY_BUDGET_USD'
    | 'ANSWER_MAX_COST_USD'
    | 'GLOBAL_DAILY_COST_LIMIT_USD'
    | 'ANSWER_TIMEOUT_MS'
    | 'RATE_LIMIT_MESSAGES_PER_VISITOR_DAY'
    | 'RATE_LIMIT_MESSAGES_PER_IP_DAY'
    | 'CHALLENGE_SESSIONS_PER_IP_HOUR'
    | 'CHALLENGE_MESSAGES_PER_IP_DAY'
    | 'RATE_LIMIT_ORDER_LOOKUPS_PER_VISITOR_HOUR'
    | 'RATE_LIMIT_ORDER_LOOKUPS_PER_SITE_HOUR'
  > &
    Partial<Pick<Config, 'TRACE_BODY_SAMPLE_RATE'>>;
  database: Database;
  rateLimiter: RateLimiter;
  tokens: VisitorTokens;
  model: AnswerModel;
  /** Needed by real models: the shop's search index (B-06). The fake model needs none. */
  searchIndex?: SearchIndex | undefined;
  /** Turnstile (B-08). Without it, an IP over the challenge thresholds gets 429. */
  challenge?: { siteKey: string; verifier: ChallengeVerifier } | undefined;
  /** Today's spend of all shops, for GLOBAL_DAILY_COST_LIMIT_USD. */
  globalSpend?: GlobalSpend | undefined;
  /**
   * Signed customers and order lookups (B-10). Without it, a session with a customer is refused and
   * no site gets the `orders` tool.
   */
  orders?: OrderSupport | undefined;
  /**
   * Merchant sign-in (`/api/auth/*`) and the merchant API (`/v1/merchant/*`), B-12. Without it both
   * answer 404, and the chat API works as before.
   */
  merchant?: Omit<MerchantRoutesOptions, 'database'> | undefined;
}

export function createApp({
  config,
  database,
  rateLimiter,
  tokens,
  model,
  searchIndex,
  challenge,
  globalSpend,
  orders,
  merchant,
}: AppDependencies) {
  const app = new Hono<{ Variables: RequestIdVariables }>();
  const budget = {
    defaultMonthlyUsd: config.DEFAULT_TENANT_MONTHLY_BUDGET_USD,
    answerCeilingUsd: config.ANSWER_MAX_COST_USD,
  };
  const ipKey = (c: Context) => rateLimitKey(clientIp(c, config.TRUSTED_PROXY_HOPS));

  /**
   * Turnstile gate for new sessions (B-08): an IP that opened many sessions this hour or sent many
   * messages today must solve a challenge once; a solved challenge counts for 24 hours. New tokens
   * are the way around the per-visitor limits, so this is where the check sits.
   */
  async function requireHumanIfSuspicious(
    c: Context,
    origin: string,
    challengeToken: string | undefined,
  ) {
    const ip = clientIp(c, config.TRUSTED_PROXY_HOPS);
    const key = rateLimitKey(ip);
    const sessions = await rateLimiter.count('session-ip-hour', key, HOUR_MS);
    const suspicious =
      sessions > config.CHALLENGE_SESSIONS_PER_IP_HOUR ||
      (await rateLimiter.peek('message-ip-day', key)) > config.CHALLENGE_MESSAGES_PER_IP_DAY;
    if (!suspicious || (await rateLimiter.isMarked('human', key))) return;
    if (!challenge) {
      throw new ApiError(429, 'rate_limited', 'Too many requests', { 'retry-after': '3600' });
    }
    const hostname = new URL(origin).hostname;
    if (challengeToken && (await challenge.verifier.verify(challengeToken, { ip, hostname }))) {
      await rateLimiter.mark('human', key, DAY_MS);
      return;
    }
    const error = new ApiError(403, 'challenge_required', 'Please confirm you are not a robot');
    error.challenge = { provider: 'turnstile', siteKey: challenge.siteKey };
    throw error;
  }

  // Request ID (B-11): from a proxy in front of us if it sends a short one, else ours. Every log line
  // of the request carries it, and the response returns it for support.
  app.use('*', requestId({ limitLength: 64 }), async (c, next) => {
    const started = performance.now();
    await withLogContext({ requestId: c.get('requestId') }, async () => {
      await next();
      if (c.req.path === '/healthz') return;
      // For a streamed answer: when the stream starts, not when it ends (the trace has that).
      log.info('request', {
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        durationMs: Math.round(performance.now() - started),
      });
    });
  });

  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json(error.toBody(), error.status, error.headers);
    logError(`${c.req.method} ${c.req.path}`, error);
    const internal = new ApiError(500, 'internal_error', 'Something went wrong');
    return c.json(internal.toBody(), internal.status);
  });
  app.notFound((c) => c.json(new ApiError(404, 'not_found', 'Not found').toBody(), 404));

  app.get('/healthz', (c) => c.json({ status: 'ok' }));
  app.route('/', createPushRoutes({ config, database, rateLimiter, ipKey }));

  if (merchant) {
    // Better Auth rate-limits by client IP. It reads only our header, set here from the address we
    // trust (TRUSTED_PROXY_HOPS), so a client cannot pick its own.
    app.on(
      ['GET', 'POST'],
      '/api/auth/*',
      bodyLimit({
        maxSize: 16 * 1024,
        onError: () => {
          throw new ApiError(413, 'payload_too_large', 'Request is too large');
        },
      }),
      async (c) => {
        const headers = new Headers(c.req.raw.headers);
        headers.set(CLIENT_IP_HEADER, clientIp(c, config.TRUSTED_PROXY_HOPS));
        const init: RequestInit = { method: c.req.method, headers };
        if (c.req.method === 'POST') init.body = await c.req.arrayBuffer();
        return merchant.auth.handler(new Request(c.req.raw.url, init));
      },
    );
    app.route('/v1/merchant', createMerchantRoutes({ ...merchant, database }));
  }

  // Any origin may read responses, because there are no cookies. Which shop a website may use is
  // decided by its allowlist on every request, not by CORS.
  app.use(
    '/v1/chat/*',
    cors({
      origin: '*',
      allowMethods: ['POST'],
      allowHeaders: ['authorization', 'content-type'],
      exposeHeaders: ['retry-after', 'x-request-id', 'x-vercel-ai-ui-message-stream'],
      maxAge: 600,
    }),
    bodyLimit({
      maxSize: 16 * 1024,
      onError: () => {
        throw new ApiError(413, 'payload_too_large', 'Request is too large');
      },
    }),
  );

  app.post('/v1/chat/sessions', async (c) => {
    await rateLimiter.hit('session-ip', ipKey(c), config.RATE_LIMIT_SESSIONS_PER_IP);
    const { siteKey, challengeToken, customer } = await readBody(c, CreateSessionRequestSchema);
    const site = await database.resolveSite(siteKey);
    if (site) addLogContext({ tenantId: site.tenantId, siteId: site.siteId });
    const origin = c.req.header('origin');
    assertAllowed(site, origin);
    // assertAllowed() has checked that the origin is set and allowed.
    await requireHumanIfSuspicious(c, origin as string, challengeToken);
    // Only a customer the shop signed with its site secret; anything else is refused, not ignored,
    // so the shop sees its integration is wrong (the widget then starts an anonymous session).
    const customerId = customer && (await verifiedCustomerId(database, orders, site, customer));
    const visitor = {
      visitorId: newVisitorId(),
      tenantId: site.tenantId,
      siteId: site.siteId,
      ...(customerId ? { customerId } : {}),
    };
    const session: SessionResponse = {
      ...(await tokens.issue(visitor)),
      site: await loadPublicSite(database, visitor, origin),
    };
    return c.json(session, 201);
  });

  app.post('/v1/chat/sessions/refresh', async (c) => {
    await rateLimiter.hit('session-ip', ipKey(c), config.RATE_LIMIT_SESSIONS_PER_IP);
    const visitor = await tokens.verify(c.req.header('authorization'));
    addLogContext({ tenantId: visitor.tenantId, siteId: visitor.siteId });
    const site = await loadPublicSite(database, visitor, c.req.header('origin'));
    const session: SessionResponse = { ...(await tokens.issue(visitor)), site };
    return c.json(session);
  });

  app.post('/v1/chat/messages', async (c) => {
    await rateLimiter.hit('message-ip', ipKey(c), config.RATE_LIMIT_MESSAGES_PER_IP);
    const visitor = await tokens.verify(c.req.header('authorization'));
    addLogContext({ tenantId: visitor.tenantId, siteId: visitor.siteId });
    // The visitor first: a blocked visitor must not use up the shop's shared allowance.
    await rateLimiter.hit(
      'message-visitor',
      visitor.visitorId,
      config.RATE_LIMIT_MESSAGES_PER_VISITOR,
    );
    await rateLimiter.hit(
      'message-visitor-day',
      visitor.visitorId,
      config.RATE_LIMIT_MESSAGES_PER_VISITOR_DAY,
      DAY_MS,
    );
    // Also the signal for the Turnstile gate on new sessions from this IP.
    await rateLimiter.hit(
      'message-ip-day',
      ipKey(c),
      config.RATE_LIMIT_MESSAGES_PER_IP_DAY,
      DAY_MS,
    );
    await rateLimiter.hit(
      'message-tenant',
      visitor.tenantId,
      config.RATE_LIMIT_MESSAGES_PER_TENANT,
    );
    const { conversationId, text } = await readBody(c, SendMessageRequestSchema);
    const globalLimit = config.GLOBAL_DAILY_COST_LIMIT_USD;
    if (globalSpend && globalLimit !== undefined && (await globalSpend.today()) >= globalLimit) {
      log.warn('Global daily cost limit reached: answers paused', { limitUsd: globalLimit });
      throw new ApiError(503, 'budget_exhausted', 'The assistant is not available at the moment');
    }
    // One trace per answer (B-11): search, model requests and tools are its children. Started after
    // the cheap refusals above, so rate-limited requests leave no trace.
    const scope: TraceScope = {
      tenantId: visitor.tenantId,
      siteId: visitor.siteId,
      requestId: c.get('requestId'),
      sampled: sampleBodies(config.TRACE_BODY_SAMPLE_RATE ?? 0),
    };
    const answerTrace = startTrace('chat.answer', scope);
    try {
      return await withTraceContext(answerTrace.context, async () => {
        // Latency plan A1 (B-08): search the question while the session is checked and the question is
        // stored. Same tenant and site as the token; capabilities are checked once the site is loaded.
        const prefetchStop = new AbortController();
        const prefetch =
          searchIndex &&
          startPrefetch(
            createShopTools({
              database,
              index: searchIndex,
              tenantId: visitor.tenantId,
              siteId: visitor.siteId,
              capabilities: CAPABILITIES,
            }),
            text,
            AbortSignal.any([prefetchStop.signal, c.req.raw.signal]),
          );
        // A refused request must not leave a search running, nor an unhandled rejection.
        prefetch?.result.catch(() => undefined);
        let started: Awaited<ReturnType<typeof startAnswer>>;
        try {
          started = await startAnswer(
            database,
            visitor,
            {
              origin: c.req.header('origin'),
              conversationId,
              text,
              customerRef:
                orders && visitor.customerId
                  ? customerRef(orders.secrets, visitor.tenantId, visitor.customerId)
                  : undefined,
            },
            budget,
          );
        } catch (error) {
          prefetchStop.abort();
          throw error;
        }
        scope.sessionId = started.conversationId;
        answerTrace.span.setAttribute(ATTR.session, started.conversationId);
        // Tools are bound to the tenant and site of the verified token, never to anything in the body.
        const allowedPrefetch =
          prefetch && keepAllowed(prefetch, started.capabilities, prefetchStop);
        const context = searchIndex && {
          shop: started.shop,
          shopperTurns: started.shopperTurns,
          prefetch: allowedPrefetch,
          tools: createShopTools({
            database,
            index: searchIndex,
            tenantId: visitor.tenantId,
            siteId: visitor.siteId,
            capabilities: started.capabilities,
            ...(orders && started.orderLookup
              ? {
                  getOrderStatus: orderStatusLookup({
                    orders,
                    limits: config,
                    rateLimiter,
                    site: { siteId: visitor.siteId, ...started.orderLookup },
                    visitor,
                  }),
                }
              : {}),
          }),
        };
        return streamAnswer({
          model,
          started,
          context,
          signal: c.req.raw.signal,
          timeoutMs: config.ANSWER_TIMEOUT_MS,
          trace: answerTrace.span,
          save: async (answer) => {
            await finishAnswer(database, visitor, started, answer);
            // After the answer is stored; a failure here must not lose it.
            await globalSpend?.add(answer.report?.costUsd ?? 0).catch((error: unknown) => {
              logError('Global spend not counted', error);
            });
          },
        });
      });
    } catch (error) {
      // Refused before the stream started (budget, inactive shop, bad conversation): the stream
      // ends the trace otherwise.
      if (error instanceof ApiError) failObservation(answerTrace.span, error.code, 'WARNING');
      else failObservation(answerTrace.span, errorChain(error));
      answerTrace.span.end();
      throw error;
    }
  });

  app.post('/v1/chat/messages/:id/feedback', async (c) => {
    // Own counters, so ratings never use up a shopper's questions.
    await rateLimiter.hit('feedback-ip', ipKey(c), config.RATE_LIMIT_MESSAGES_PER_IP);
    const visitor = await tokens.verify(c.req.header('authorization'));
    addLogContext({ tenantId: visitor.tenantId, siteId: visitor.siteId });
    const { feedback } = await readBody(c, FeedbackRequestSchema);
    await setFeedback(database, visitor, c.req.param('id'), {
      origin: c.req.header('origin'),
      feedback,
    });
    return c.body(null, 204);
  });

  return app;
}

/**
 * The prefetch searched with every capability before the site was loaded; keep only what this site
 * may use. A site without products gets no product results, and without pages no page results.
 */
function keepAllowed(
  prefetch: Prefetch,
  capabilities: readonly Capability[],
  stop: AbortController,
): Prefetch | undefined {
  const products = capabilities.includes('products');
  const pages = capabilities.includes('pages');
  if (!products && !pages) {
    stop.abort();
    return undefined;
  }
  return {
    activity:
      prefetch.activity === 'searching_products' && !products
        ? 'searching_pages'
        : prefetch.activity,
    result: prefetch.result.then(
      (found) =>
        found && {
          ...found,
          products: products ? found.products : [],
          pages: pages ? found.pages : [],
        },
    ),
  };
}
