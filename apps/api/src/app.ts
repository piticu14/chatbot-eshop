import type { AnswerModel } from '@eshop-chat/agent';
import {
  CreateSessionRequestSchema,
  FeedbackRequestSchema,
  SendMessageRequestSchema,
  type SessionResponse,
} from '@eshop-chat/contracts';
import { type Database, newVisitorId } from '@eshop-chat/db';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import type { z } from 'zod';
import { streamAnswer } from './answer-stream.ts';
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
import type { RateLimiter } from './rate-limit.ts';
import type { VisitorTokens } from './visitor-token.ts';

export interface AppDependencies {
  config: Pick<
    Config,
    | 'TRUSTED_PROXY_HOPS'
    | 'RATE_LIMIT_SESSIONS_PER_IP'
    | 'RATE_LIMIT_MESSAGES_PER_VISITOR'
    | 'RATE_LIMIT_MESSAGES_PER_IP'
    | 'RATE_LIMIT_MESSAGES_PER_TENANT'
  >;
  database: Database;
  rateLimiter: RateLimiter;
  tokens: VisitorTokens;
  model: AnswerModel;
}

export function createApp({ config, database, rateLimiter, tokens, model }: AppDependencies) {
  const app = new Hono();
  const ipKey = (c: Context) => rateLimitKey(clientIp(c, config.TRUSTED_PROXY_HOPS));

  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json(error.toBody(), error.status, error.headers);
    logError(`${c.req.method} ${c.req.path}`, error);
    const internal = new ApiError(500, 'internal_error', 'Something went wrong');
    return c.json(internal.toBody(), internal.status);
  });
  app.notFound((c) => c.json(new ApiError(404, 'not_found', 'Not found').toBody(), 404));

  app.get('/healthz', (c) => c.json({ status: 'ok' }));

  // Any origin may read responses, because there are no cookies. Which shop a website may use is
  // decided by its allowlist on every request, not by CORS.
  app.use(
    '/v1/chat/*',
    cors({
      origin: '*',
      allowMethods: ['POST'],
      allowHeaders: ['authorization', 'content-type'],
      exposeHeaders: ['retry-after', 'x-vercel-ai-ui-message-stream'],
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
    const { siteKey } = await readBody(c, CreateSessionRequestSchema);
    const site = await database.resolveSite(siteKey);
    const origin = c.req.header('origin');
    assertAllowed(site, origin);
    const visitor = {
      visitorId: newVisitorId(),
      tenantId: site.tenantId,
      siteId: site.siteId,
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
    const site = await loadPublicSite(database, visitor, c.req.header('origin'));
    const session: SessionResponse = { ...(await tokens.issue(visitor)), site };
    return c.json(session);
  });

  app.post('/v1/chat/messages', async (c) => {
    await rateLimiter.hit('message-ip', ipKey(c), config.RATE_LIMIT_MESSAGES_PER_IP);
    const visitor = await tokens.verify(c.req.header('authorization'));
    // The visitor first: a blocked visitor must not use up the shop's shared allowance.
    await rateLimiter.hit(
      'message-visitor',
      visitor.visitorId,
      config.RATE_LIMIT_MESSAGES_PER_VISITOR,
    );
    await rateLimiter.hit(
      'message-tenant',
      visitor.tenantId,
      config.RATE_LIMIT_MESSAGES_PER_TENANT,
    );
    const { conversationId, text } = await readBody(c, SendMessageRequestSchema);
    const started = await startAnswer(database, visitor, {
      origin: c.req.header('origin'),
      conversationId,
      text,
    });
    return streamAnswer({
      model,
      started,
      signal: c.req.raw.signal,
      save: (answer) => finishAnswer(database, visitor.tenantId, started.messageId, answer),
    });
  });

  app.post('/v1/chat/messages/:id/feedback', async (c) => {
    // Own counters, so ratings never use up a shopper's questions.
    await rateLimiter.hit('feedback-ip', ipKey(c), config.RATE_LIMIT_MESSAGES_PER_IP);
    const visitor = await tokens.verify(c.req.header('authorization'));
    const { feedback } = await readBody(c, FeedbackRequestSchema);
    await setFeedback(database, visitor, c.req.param('id'), {
      origin: c.req.header('origin'),
      feedback,
    });
    return c.body(null, 204);
  });

  return app;
}

async function readBody<S extends z.ZodType>(c: Context, schema: S): Promise<z.output<S>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, 'invalid_request', 'The request body must be JSON');
  }
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const problems = result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`);
  throw new ApiError(400, 'invalid_request', problems.join('; '));
}
