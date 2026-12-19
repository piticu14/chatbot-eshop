import { readFileSync, writeFileSync } from 'node:fs';
import {
  ApiErrorResponseSchema,
  CanonicalOrderSchema,
  CreateSessionRequestSchema,
  CustomerIdentitySchema,
  FeedbackRequestSchema,
  JsonFeedProductSchema,
  MAX_PUSH_BATCH,
  OrderLookupRequestSchema,
  OrderLookupResponseSchema,
  PushBatchRequestSchema,
  PushBatchResponseSchema,
  PushPageSchema,
  PushProductSchema,
  PushResultSchema,
  SendMessageRequestSchema,
  SessionResponseSchema,
  WEBHOOK_SIGNATURE_HEADER,
} from '@eshop-chat/contracts';
import { z } from 'zod';

/**
 * The machine-readable half of docs/integration-guide (B-10): JSON Schemas and an OpenAPI 3.1 file,
 * generated from the Zod contracts so they cannot drift. `pnpm --filter api integration-guide`
 * writes them; test/integration-guide.test.ts fails when the files differ from the code.
 */

export const GUIDE_DIR = new URL('../../../../docs/integration-guide/', import.meta.url);

/** Shop-facing schemas, one file each. `input`: what the shop may send (defaults optional). */
const SCHEMAS: Record<string, { schema: z.ZodType; io: 'input' | 'output'; title: string }> = {
  'customer-identity': {
    schema: CustomerIdentitySchema,
    io: 'input',
    title: 'Signed customer for EshopChat.init({ customer })',
  },
  'order-lookup-request': {
    schema: OrderLookupRequestSchema,
    io: 'output',
    title: 'Order-lookup webhook: what we send to the shop',
  },
  'order-lookup-response': {
    schema: OrderLookupResponseSchema,
    io: 'input',
    title: 'Order-lookup webhook: what the shop answers',
  },
  'canonical-order': { schema: CanonicalOrderSchema, io: 'input', title: 'One order' },
  'json-feed-product': {
    schema: JsonFeedProductSchema,
    io: 'input',
    title: 'One product in a JSON feed',
  },
  'push-product': { schema: PushProductSchema, io: 'input', title: 'Push API: one product' },
  'push-page': { schema: PushPageSchema, io: 'input', title: 'Push API: one page' },
};

function jsonSchema(schema: z.ZodType, io: 'input' | 'output') {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io, unrepresentable: 'throw' });
  return rest;
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

function openApi() {
  const components: Record<string, unknown> = {};
  const ref = (name: string, schema: z.ZodType, io: 'input' | 'output') => {
    components[name] = jsonSchema(schema, io);
    return { $ref: `#/components/schemas/${name}` };
  };
  const body = (schema: object) => ({
    required: true,
    content: { 'application/json': { schema } },
  });
  const ok = (description: string, schema?: object) => ({
    description,
    ...(schema ? { content: { 'application/json': { schema } } } : {}),
  });
  const error = ref('ApiError', ApiErrorResponseSchema, 'output');
  const errors = (...codes: number[]) =>
    Object.fromEntries(
      codes.map((code) => [
        String(code),
        { description: 'See error.code', content: { 'application/json': { schema: error } } },
      ]),
    );
  const externalId = (max: number) => ({
    name: 'externalId',
    in: 'path',
    required: true,
    schema: { type: 'string', minLength: 1, maxLength: max },
  });
  const pushResult = ref('PushResult', PushResultSchema, 'output');

  return {
    openapi: '3.1.0',
    info: {
      title: 'E-shop chat API',
      version: '1',
      description:
        'Chat API for the widget (visitor token) and push API for the shop’s server (secret key). ' +
        'The order-lookup webhook is under `webhooks`. Generated from packages/contracts; see README.md.',
    },
    servers: [{ url: 'https://api.example.com', description: 'Replace with the API address' }],
    paths: {
      '/v1/chat/sessions': {
        post: {
          summary: 'Start a visitor session (the widget calls this)',
          description:
            'Allowed only from the site’s allowed origins. `customer` must be signed with the site secret, or the answer is 403 `customer_not_verified`.',
          security: [],
          requestBody: body(ref('CreateSessionRequest', CreateSessionRequestSchema, 'input')),
          responses: {
            '201': ok('Session', ref('SessionResponse', SessionResponseSchema, 'output')),
            ...errors(400, 403, 429, 503),
          },
        },
      },
      '/v1/chat/sessions/refresh': {
        post: {
          summary: 'Refresh the visitor token before it expires',
          security: [{ visitorToken: [] }],
          responses: {
            '200': ok('New token', { $ref: '#/components/schemas/SessionResponse' }),
            ...errors(401, 403),
          },
        },
      },
      '/v1/chat/messages': {
        post: {
          summary: 'Send a shopper message; the answer streams back',
          description:
            'Server-sent events in the AI SDK UI message stream format (v1): `start` (with `messageMetadata.conversationId`), `text-start`/`text-delta`/`text-end`, `data-products`, `data-status`, `source-url`, `finish`, then `[DONE]`. A failed answer ends with an `error` part.',
          security: [{ visitorToken: [] }],
          requestBody: body(ref('SendMessageRequest', SendMessageRequestSchema, 'input')),
          responses: {
            '200': {
              description: 'Event stream',
              content: { 'text/event-stream': { schema: { type: 'string' } } },
            },
            ...errors(400, 401, 403, 404, 429, 503),
          },
        },
      },
      '/v1/chat/messages/{id}/feedback': {
        post: {
          summary: 'Thumbs up or down for an answer',
          security: [{ visitorToken: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: body(ref('FeedbackRequest', FeedbackRequestSchema, 'input')),
          responses: { '204': { description: 'Saved' }, ...errors(400, 401, 404) },
        },
      },
      '/v1/catalog/products:batch': {
        post: {
          summary: `Add or change up to ${MAX_PUSH_BATCH} products`,
          security: [{ apiKey: [] }],
          requestBody: body(ref('PushBatchRequest', PushBatchRequestSchema, 'input')),
          responses: {
            '200': ok(
              'Counts and per-item errors',
              ref('PushBatchResponse', PushBatchResponseSchema, 'output'),
            ),
            ...errors(400, 401, 403, 413, 429),
          },
        },
      },
      '/v1/catalog/products/{externalId}': {
        put: {
          summary: 'Add or change one product',
          security: [{ apiKey: [] }],
          parameters: [externalId(200)],
          requestBody: body(ref('PushProduct', PushProductSchema, 'input')),
          responses: { '200': ok('Result', pushResult), ...errors(400, 401, 403, 413, 429) },
        },
        delete: {
          summary: 'Delete one product',
          security: [{ apiKey: [] }],
          parameters: [externalId(200)],
          responses: { '204': { description: 'Deleted' }, ...errors(400, 401, 403, 429) },
        },
      },
      '/v1/content/{externalId}': {
        put: {
          summary: 'Add or change one page',
          security: [{ apiKey: [] }],
          parameters: [externalId(500)],
          requestBody: body(ref('PushPage', PushPageSchema, 'input')),
          responses: { '200': ok('Result', pushResult), ...errors(400, 401, 403, 413, 429) },
        },
        delete: {
          summary: 'Delete one page',
          security: [{ apiKey: [] }],
          parameters: [externalId(500)],
          responses: { '204': { description: 'Deleted' }, ...errors(400, 401, 403, 429) },
        },
      },
    },
    webhooks: {
      orderLookup: {
        post: {
          summary: 'Order lookup: we call the shop’s URL',
          description: `Signed in the \`${WEBHOOK_SIGNATURE_HEADER}\` header: \`t=<unix seconds>,v1=<hex HMAC-SHA256(site secret, t + "." + raw body)>\`. Reject other signatures and timestamps more than 300 s away. Answer \`{"order": null}\` when the order does not exist or the proof does not match. No redirects; 5 s timeout; at most 64 KB.`,
          parameters: [
            {
              name: WEBHOOK_SIGNATURE_HEADER,
              in: 'header',
              required: true,
              schema: { type: 'string', pattern: '^t=\\d+,v1=[0-9a-f]{64}$' },
            },
          ],
          requestBody: body(ref('OrderLookupRequest', OrderLookupRequestSchema, 'output')),
          responses: {
            '200': ok(
              'The order, or null',
              ref('OrderLookupResponse', OrderLookupResponseSchema, 'input'),
            ),
          },
        },
      },
    },
    components: {
      securitySchemes: {
        visitorToken: {
          type: 'http',
          scheme: 'bearer',
          description: 'From /v1/chat/sessions',
        },
        apiKey: {
          type: 'http',
          scheme: 'bearer',
          description: 'The site’s secret key `sk_live_…`; server-side only',
        },
      },
      schemas: components,
    },
  };
}

/** Every generated file, by path relative to docs/integration-guide/. */
export function generatedFiles(): Record<string, string> {
  const files: Record<string, string> = { 'openapi.json': json(openApi()) };
  for (const [name, { schema, io, title }] of Object.entries(SCHEMAS)) {
    files[`schemas/${name}.schema.json`] = json({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $id: `urn:eshop-chat:schema:${name}`,
      title,
      ...jsonSchema(schema, io),
    });
  }
  return files;
}

/** Files that differ from the code. */
export function staleFiles(): string[] {
  return Object.entries(generatedFiles()).flatMap(([path, text]) => {
    try {
      return readFileSync(new URL(path, GUIDE_DIR), 'utf8') === text ? [] : [path];
    } catch {
      return [path];
    }
  });
}

if (import.meta.main) {
  const { mkdirSync } = await import('node:fs');
  mkdirSync(new URL('schemas/', GUIDE_DIR), { recursive: true });
  for (const [path, text] of Object.entries(generatedFiles())) {
    writeFileSync(new URL(path, GUIDE_DIR), text);
  }
  console.log(`Wrote ${Object.keys(generatedFiles()).length} files to docs/integration-guide/`);
}
