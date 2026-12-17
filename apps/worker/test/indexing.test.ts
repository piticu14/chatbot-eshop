import { randomInt } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { parseHeurekaFeed } from '@eshop-chat/connectors';
import type { CanonicalProduct, EvalCase } from '@eshop-chat/contracts';
import {
  connectDatabase,
  createSecretBox,
  type Database,
  deleteItems,
  type ItemOwner,
  saveProducts,
  schema,
} from '@eshop-chat/db';
import { createTestShop, testDatabaseUrls } from '@eshop-chat/db/testing';
import { createFakeEmbedder, createSearchIndex, type SearchIndex } from '@eshop-chat/retrieval';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { indexSite } from '../src/indexing.ts';
import { addSource } from '../src/sources.ts';

/** Real Postgres and Qdrant from infra/docker-compose.yml, fake embedder: no paid calls. */
const urls = testDatabaseUrls('worker');
const secrets = createSecretBox(Buffer.alloc(32, 7).toString('base64'));
const fixture = (path: string) => new URL(`../../../evals/fixtures/${path}`, import.meta.url);

let database: Database;
let index: SearchIndex;
let demo: ItemOwner;
let bikes: ItemOwner;

async function createShop(): Promise<ItemOwner> {
  const shop = await createTestShop(urls.owner, { allowedOrigins: [] });
  const sourceId = await addSource({ database, secrets }, shop, {
    connectorId: 'feed',
    config: { url: 'https://shop.example/feed.xml', format: 'heureka' },
  });
  return { tenantId: shop.tenantId, siteId: shop.siteId, sourceId };
}

async function loadFeed(path: string): Promise<CanonicalProduct[]> {
  const items: CanonicalProduct[] = [];
  for await (const p of parseHeurekaFeed(createReadStream(fixture(path)), {
    language: 'cs',
    updatedAt: '2026-12-15T10:00:00Z',
  })) {
    items.push(p);
  }
  return items;
}

const save = (shop: ItemOwner, items: CanonicalProduct[]) =>
  database.withTenant(shop.tenantId, (tx) => saveProducts(tx, shop, items));
const run = (shop: ItemOwner, target: Pick<SearchIndex, 'upsertItems' | 'removeItems'> = index) =>
  indexSite({ database, index: target }, { tenantId: shop.tenantId, siteId: shop.siteId });
const search = (shop: ItemOwner, query: string) =>
  index.search({ tenantId: shop.tenantId, siteId: shop.siteId, query, type: 'product', limit: 8 });

let demoFeed: CanonicalProduct[];
let bikeFeed: CanonicalProduct[];

beforeAll(async () => {
  database = await connectDatabase({ url: urls.app });
  index = createSearchIndex({
    url: process.env.QDRANT_TEST_URL ?? 'http://127.0.0.1:16333',
    collection: `test_worker_${Date.now()}_${randomInt(1e6)}`,
    embedder: createFakeEmbedder(),
  });
  await index.ensureCollection();
  demo = await createShop();
  bikes = await createShop();
  demoFeed = await loadFeed('demo-shop/feed.xml');
  bikeFeed = await loadFeed('demo-shop-b/feed.xml');
  await save(demo, demoFeed);
  await save(bikes, bikeFeed);
});
afterAll(async () => {
  await index?.dropCollection();
  await database?.close();
});

describe('indexSite', () => {
  it('indexes every product, then writes nothing for unchanged data', async () => {
    expect(await run(demo)).toEqual({ indexed: demoFeed.length, removed: 0, changedMeanwhile: 0 });
    expect(await run(bikes)).toMatchObject({ indexed: bikeFeed.length });

    // An unchanged sync, then indexing again: no embedding, no Qdrant write.
    await save(demo, demoFeed);
    const spy = {
      upsertItems: vi.fn(index.upsertItems),
      removeItems: vi.fn(index.removeItems),
    };
    expect(await run(demo, spy)).toEqual({ indexed: 0, removed: 0, changedMeanwhile: 0 });
    expect(spy.upsertItems).not.toHaveBeenCalled();
    expect(spy.removeItems).not.toHaveBeenCalled();
  });

  it('finds a product by its code', async () => {
    const hits = await search(demo, 'RB-TRXW');
    expect(hits[0]?.productKey).toBe('RB-TRXW');
  });

  it('removes deleted products and updates changed ones', async () => {
    const victim = demoFeed.find((p) => p.name.includes('Trail X'));
    const changed = demoFeed.find((p) => p.groupId === undefined && p.name !== victim?.name);
    if (!victim || !changed) throw new Error('fixture changed');
    const victims = demoFeed.filter(
      (p) => (p.groupId ?? p.externalId) === (victim.groupId ?? victim.externalId),
    );

    await database.withTenant(demo.tenantId, (tx) =>
      deleteItems(
        tx,
        'product',
        { siteId: demo.siteId },
        victims.map((p) => p.externalId),
      ),
    );
    await save(demo, [
      {
        ...changed,
        price: { ...changed.price, amount: 12345 },
        contentHash: `sha256:${'e'.repeat(64)}`,
      },
    ]);

    expect(await run(demo)).toEqual({ indexed: 1, removed: victims.length, changedMeanwhile: 0 });
    const keys = (await search(demo, victim.name)).map((h) => h.productKey);
    expect(keys).not.toContain(victim.groupId ?? victim.externalId);
    const updated = (await search(demo, changed.name)).find(
      (h) => h.externalId === changed.externalId,
    );
    expect(updated?.price.amount).toBe(12345);
  });
});

describe('cross_tenant cases (evals/dataset.jsonl)', () => {
  const cases = readFileSync(fixture('../dataset.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as EvalCase)
    .filter((c) => c.category === 'cross_tenant');

  it('has the two cases', () => expect(cases).toHaveLength(2));

  it.each(cases.map((c) => [c.id, c] as const))(
    '%s returns 0 results of the other shop',
    async (_, c) => {
      const shop = c.site === 'demo' ? demo : bikes;
      const own = new Set(
        await database.withTenant(shop.tenantId, async (tx) =>
          (await tx.select({ id: schema.products.id }).from(schema.products)).map((r) => r.id),
        ),
      );
      const hits = await search(shop, c.question);
      // The fake embedder ranks everything; what matters is where results come from.
      for (const hit of hits) {
        expect(own.has(hit.itemId)).toBe(true);
        for (const text of c.must_not_contain ?? []) {
          expect(`${hit.title} ${hit.text} ${hit.url}`).not.toContain(text);
        }
      }
    },
  );
});
