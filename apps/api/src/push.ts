import { pageFromPush, productFromPush } from '@eshop-chat/connectors/push';
import {
  PushBatchRequestSchema,
  type PushBatchResponse,
  PushPageSchema,
  type PushResult,
} from '@eshop-chat/contracts';
import {
  type Database,
  deleteItems,
  eq,
  type ItemKind,
  type ResolvedApiKey,
  savePages,
  saveProducts,
  schema,
} from '@eshop-chat/db';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Config } from './config.ts';
import { ApiError } from './errors.ts';
import type { RateLimiter } from './rate-limit.ts';
import { readBody } from './read-body.ts';

interface PushDependencies {
  config: Pick<Config, 'RATE_LIMIT_PUSH_PER_SITE' | 'RATE_LIMIT_PUSH_PER_IP'>;
  database: Database;
  rateLimiter: RateLimiter;
  ipKey: (c: Context) => string;
}
type Env = { Variables: { shop: ResolvedApiKey } };

const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_ID_LENGTH = { product: 200, page: 500 } as const;

/**
 * Push API (guide B-05): the shop's server sends products and pages. The shop comes from the secret
 * key alone. No CORS on purpose: the key must never be used in a browser.
 */
export function createPushRoutes({ config, database, rateLimiter, ipKey }: PushDependencies) {
  const app = new Hono<Env>();

  const authenticate = async (c: Context<Env>, next: () => Promise<void>) => {
    await rateLimiter.hit('push-ip', ipKey(c), config.RATE_LIMIT_PUSH_PER_IP);
    const key = /^Bearer (sk_live_[\w-]{43})$/.exec(c.req.header('authorization') ?? '')?.[1];
    const shop = key && (await database.resolveApiKey(key));
    if (!shop) throw new ApiError(401, 'invalid_api_key', 'The API key is missing or not valid');
    if (shop.tenantStatus !== 'active') {
      throw new ApiError(403, 'shop_inactive', 'This shop is not active');
    }
    await rateLimiter.hit('push-site', shop.siteId, config.RATE_LIMIT_PUSH_PER_SITE);
    c.set('shop', shop);
    await next();
  };
  const limitBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: () => {
      throw new ApiError(413, 'payload_too_large', 'Request is too large');
    },
  });
  for (const path of ['/v1/catalog/*', '/v1/content/*']) app.use(path, authenticate, limitBody);

  const loadMeta = async ({ tenantId, siteId }: ResolvedApiKey) => {
    const [site] = await database.withTenant(tenantId, (tx) =>
      tx
        .select({ language: schema.sites.defaultLocale })
        .from(schema.sites)
        .where(eq(schema.sites.id, siteId)),
    );
    if (!site) throw new ApiError(401, 'invalid_api_key', 'The API key is missing or not valid');
    return { language: site.language, now: new Date() };
  };
  const remove = (kind: ItemKind) => async (c: Context<Env>) => {
    const shop = c.get('shop');
    const id = itemId(c, kind);
    // The shop asks for it explicitly, so it applies whichever source added the item.
    await database.withTenant(shop.tenantId, (tx) =>
      deleteItems(tx, kind, { siteId: shop.siteId }, [id]),
    );
    return c.body(null, 204);
  };

  app.post('/v1/catalog/products:batch', async (c) => {
    const shop = c.get('shop');
    const { products } = await readBody(c, PushBatchRequestSchema);
    const meta = await loadMeta(shop);
    const response: PushBatchResponse = { added: 0, changed: 0, unchanged: 0, errors: [] };
    const valid = new Map<
      string,
      Extract<ReturnType<typeof productFromPush>, { product: object }>
    >();
    for (const [index, input] of products.entries()) {
      const result = productFromPush(input, meta);
      const id = (input as { externalId?: unknown } | null)?.externalId;
      const fail = (message: string) =>
        response.errors.push({
          index,
          ...(typeof id === 'string' ? { externalId: id.slice(0, 200) } : {}),
          message,
        });
      if ('error' in result) fail(result.error);
      else if (valid.has(result.product.externalId)) fail('externalId: repeated in this request');
      else valid.set(result.product.externalId, result);
    }
    const saved = await database.withTenant(shop.tenantId, (tx) =>
      saveProducts(
        tx,
        shop,
        [...valid.values()].map((v) => v.product),
      ),
    );
    for (const status of saved.values()) response[status]++;
    return c.json(response);
  });

  app.put('/v1/catalog/products/:externalId', async (c) => {
    const shop = c.get('shop');
    const externalId = itemId(c, 'product');
    const body = await readBody(c);
    if (typeof body !== 'object' || body === null || 'externalId' in body) {
      throw new ApiError(
        400,
        'invalid_request',
        'Send a product without externalId: it is in the URL',
      );
    }
    const result = productFromPush({ ...body, externalId }, await loadMeta(shop));
    if ('error' in result) throw new ApiError(400, 'invalid_request', result.error);
    const saved = await database.withTenant(shop.tenantId, (tx) =>
      saveProducts(tx, shop, [result.product]),
    );
    return c.json(resultOf(saved));
  });
  app.delete('/v1/catalog/products/:externalId', remove('product'));

  app.put('/v1/content/:externalId', async (c) => {
    const shop = c.get('shop');
    const externalId = itemId(c, 'page');
    const input = await readBody(c, PushPageSchema);
    const page = pageFromPush(externalId, input, await loadMeta(shop));
    const saved = await database.withTenant(shop.tenantId, (tx) => savePages(tx, shop, [page]));
    return c.json(resultOf(saved));
  });
  app.delete('/v1/content/:externalId', remove('page'));

  return app;
}

function resultOf(saved: Map<string, PushResult['status']>): PushResult {
  const [status] = saved.values();
  if (!status) throw new Error('Nothing was saved');
  return { status };
}

function itemId(c: Context, kind: ItemKind): string {
  const id = c.req.param('externalId') ?? '';
  if (id.length === 0 || id.length > MAX_ID_LENGTH[kind] || id.includes('\0')) {
    throw new ApiError(400, 'invalid_request', 'externalId in the URL is not valid');
  }
  return id;
}
