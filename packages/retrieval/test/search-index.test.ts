import { randomInt } from 'node:crypto';
import { QdrantClient } from '@qdrant/js-client-rest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PageInput, type ProductInput, pageItem, productItem } from '../src/documents.ts';
import { createFakeEmbedder } from '../src/embedder.ts';
import type { Reranker } from '../src/reranker.ts';
import {
  assertScope,
  createSearchIndex,
  type Scope,
  type SearchIndex,
} from '../src/search-index.ts';

/** Runs against the local Qdrant (infra/docker-compose.yml) with the fake embedder: no paid calls. */
const QDRANT_URL = process.env.QDRANT_TEST_URL ?? 'http://127.0.0.1:16333';
const client = new QdrantClient({ url: QDRANT_URL, checkCompatibility: false });

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const fakeId = (prefix: string) =>
  `${prefix}_${randomInt(8)}${Array.from({ length: 25 }, () => CROCKFORD[randomInt(32)]).join('')}`;
const shop = (): Scope => ({ tenantId: fakeId('ten'), siteId: fakeId('site') });

let n = 0;
const product = (over: Partial<ProductInput>): ProductInput => ({
  id: fakeId('prod'),
  externalId: `X-${++n}`,
  groupId: null,
  sku: null,
  ean: null,
  name: 'Produkt',
  description: null,
  url: `https://shop.example/p/${n}`,
  language: 'cs',
  priceAmount: 1000,
  priceCurrency: 'CZK',
  availability: 'in_stock',
  brand: null,
  categoryPath: null,
  attributes: null,
  variants: null,
  ...over,
});
const page = (over: Partial<PageInput>): PageInput => ({
  id: fakeId('page'),
  externalId: `/page-${++n}`,
  url: `https://shop.example/page-${n}`,
  title: 'Stránka',
  kind: 'other',
  text: '',
  headingPath: null,
  language: 'cs',
  ...over,
});

let index: SearchIndex;
const a = shop();
const b = shop();
const count = async (filter?: object) =>
  (await client.count(index.collection, { exact: true, ...(filter ? { filter } : {}) })).count;

beforeAll(async () => {
  index = createSearchIndex({
    url: QDRANT_URL,
    collection: `test_retrieval_${Date.now()}_${randomInt(1e6)}`,
    embedder: createFakeEmbedder(),
    client,
  });
  try {
    expect(await index.ensureCollection()).toBe(true);
  } catch (cause) {
    throw new Error(
      'These tests need local services: docker compose -f infra/docker-compose.yml up -d --wait',
      { cause },
    );
  }
  // Creating a collection takes over 10 s when every package's tests use Qdrant at once.
}, 30_000);
afterAll(() => index?.dropCollection());

describe('tenant scope', () => {
  it('cannot be called without a tenant: type error and runtime error, before any request', async () => {
    await expect(
      // @ts-expect-error tenantId is required
      index.search({ siteId: a.siteId, query: 'boty', type: 'product' }),
    ).rejects.toThrow('tenantId is required');
    await expect(
      index.search({ tenantId: '', siteId: a.siteId, query: 'boty', type: 'product' }),
    ).rejects.toThrow('tenantId is required');
    await expect(
      index.search({ tenantId: "ten_x' OR 1=1", siteId: a.siteId, query: 'x', type: 'page' }),
    ).rejects.toThrow('tenantId is required');
    await expect(
      // @ts-expect-error siteId is required
      index.search({ tenantId: a.tenantId, query: 'boty', type: 'product' }),
    ).rejects.toThrow('siteId is required');
    // @ts-expect-error the scope is required for writes too
    await expect(index.upsertItems({ siteId: a.siteId }, [])).rejects.toThrow('tenantId');
    await expect(
      index.removeItems({ tenantId: a.tenantId, siteId: 'nope' }, ['x']),
    ).rejects.toThrow('siteId');
  });

  it('assertScope accepts real IDs only', () => {
    expect(() => assertScope(a)).not.toThrow();
    expect(() => assertScope(undefined)).toThrow();
    expect(() => assertScope({ tenantId: a.tenantId, siteId: a.tenantId })).toThrow();
  });

  it('never returns another tenant’s items, even for an exact match', async () => {
    const boots = product({ name: 'Trail X WP běžecké boty', externalId: 'RB-TRX' });
    const bike = product({ name: 'Velomir Ridge 29 horské kolo', externalId: 'VR-29' });
    await index.upsertItems(a, [productItem(boots)]);
    await index.upsertItems(b, [productItem(bike)]);

    const inA = await index.search({
      ...a,
      query: 'Velomir Ridge 29 horské kolo',
      type: 'product',
    });
    const inB = await index.search({ ...b, query: 'Trail X WP běžecké boty', type: 'product' });
    expect(inA.map((h) => h.externalId)).toEqual(['RB-TRX']);
    expect(inB.map((h) => h.externalId)).toEqual(['VR-29']);

    // Same tenant, other site: also separate.
    const otherSite = { tenantId: a.tenantId, siteId: fakeId('site') };
    expect(await index.search({ ...otherSite, query: 'Trail X', type: 'product' })).toEqual([]);
  });
});

describe('products', () => {
  const s = shop();
  const shoe = (size: string, availability: ProductInput['availability'], price = 2290) =>
    product({
      name: `Trail X WP ${size}`,
      externalId: `TRX-${size}`,
      groupId: 'TRX',
      categoryPath: ['Sport', 'Běžecké boty'],
      attributes: { Velikost: size },
      availability,
      priceAmount: price,
    });
  const items = [
    shoe('41', 'out_of_stock'),
    shoe('42', 'in_stock'),
    shoe('43', 'in_stock'),
    product({
      name: 'Winter Grip zimní běžecké boty',
      externalId: 'WG',
      categoryPath: ['Sport', 'Běžecké boty'],
      availability: 'out_of_stock',
      priceAmount: 2990,
    }),
    product({
      name: 'Hardshell bunda Storm',
      externalId: 'JK',
      categoryPath: ['Oblečení', 'Bundy'],
      priceAmount: 3490,
    }),
  ];
  beforeAll(() => index.upsertItems(s, items.map(productItem)));

  it('returns one hit per product, not one per size', async () => {
    const hits = await index.search({ ...s, query: 'Trail X WP běžecké boty', type: 'product' });
    const keys = hits.map((h) => h.productKey);
    expect(keys[0]).toBe('TRX');
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('filters by stock, price and category on the variant', async () => {
    const inStock = await index.search({
      ...s,
      query: 'běžecké boty',
      type: 'product',
      filters: { inStock: true },
    });
    expect(inStock.map((h) => h.productKey).sort()).toEqual(['JK', 'TRX'].sort());
    expect(inStock.every((h) => h.availability === 'in_stock')).toBe(true);

    const cheap = await index.search({
      ...s,
      query: 'boty',
      type: 'product',
      filters: { maxPrice: 2500, category: 'Běžecké boty' },
    });
    expect(cheap.map((h) => h.productKey)).toEqual(['TRX']);
    expect(cheap[0]?.price).toEqual({ amount: 2290, currency: 'CZK' });

    const jackets = await index.search({
      ...s,
      query: 'bunda',
      type: 'product',
      filters: { category: 'Bundy', minPrice: 3000 },
    });
    expect(jackets.map((h) => h.externalId)).toEqual(['JK']);
  });

  it('finds a code and words without diacritics through the keyword side', async () => {
    const bySku = await index.search({ ...s, query: 'TRX-43', type: 'product' });
    expect(bySku[0]?.productKey).toBe('TRX');
    const folded = await index.search({ ...s, query: 'zimni bezecke boty', type: 'product' });
    expect(folded[0]?.externalId).toBe('WG');
  });

  it('caps the number of results at 8', async () => {
    const hits = await index.search({ ...s, query: 'boty', type: 'product', limit: 50 });
    expect(hits.length).toBeLessThanOrEqual(8);
  });

  it('does not mix products into page results', async () => {
    expect(await index.search({ ...s, query: 'boty', type: 'page' })).toEqual([]);
  });
});

describe('writes', () => {
  it('indexing the same items again keeps one point per chunk', async () => {
    const s = shop();
    const items = [productItem(product({ name: 'A' })), productItem(product({ name: 'B' }))];
    await index.upsertItems(s, items);
    await index.upsertItems(s, items);
    expect(await count({ must: [{ key: 'tenant_id', match: { value: s.tenantId } }] })).toBe(2);
  });

  it('removes the chunks a shorter page no longer has', async () => {
    const s = shop();
    const long = page({ title: 'Doprava', text: ['A', '## B', 'B', '## C', 'C'].join('\n\n') });
    await index.upsertItems(s, [pageItem(long)]);
    const pageFilter = { must: [{ key: 'item_id', match: { value: long.id } }] };
    expect(await count(pageFilter)).toBe(3);

    await index.upsertItems(s, [pageItem({ ...long, text: 'Jen jeden odstavec.' })]);
    expect(await count(pageFilter)).toBe(1);
  });

  it('removes items, and only in the given shop', async () => {
    const s = shop();
    const other = shop();
    const item = product({ name: 'Smazat' });
    await index.upsertItems(s, [productItem(item)]);
    // The same row ID under another tenant (cannot happen in Postgres, but deletes must not care).
    await index.upsertItems(other, [productItem(item)]);

    await index.removeItems(s, [item.id]);
    expect(await index.search({ ...s, query: 'Smazat', type: 'product' })).toEqual([]);
    expect(await index.search({ ...other, query: 'Smazat', type: 'product' })).toHaveLength(1);
  });

  it('removes a whole site, and nothing of another site of the same tenant', async () => {
    const s = shop();
    const sibling = { tenantId: s.tenantId, siteId: fakeId('site') };
    const item = product({ name: 'Celý web pryč' });
    await index.upsertItems(s, [productItem(item), pageItem(page({ title: 'Doprava' }))]);
    await index.upsertItems(sibling, [productItem(item)]);

    await index.removeSite(s);
    expect(await index.search({ ...s, query: 'Celý web pryč', type: 'product' })).toEqual([]);
    expect(await index.search({ ...s, query: 'Doprava', type: 'page' })).toEqual([]);
    expect(
      await index.search({ ...sibling, query: 'Celý web pryč', type: 'product' }),
    ).toHaveLength(1);
    // @ts-expect-error the site is required: never a tenant-wide or collection-wide delete
    await expect(index.removeSite({ tenantId: s.tenantId })).rejects.toThrow('siteId');
  });

  it('rejects an existing collection with another vector size', async () => {
    const other = createSearchIndex({
      url: QDRANT_URL,
      collection: index.collection.replace(/__fake-256$/, ''),
      embedder: { ...createFakeEmbedder(256), id: 'fake-256', dimensions: 128 },
      client,
    });
    await expect(other.ensureCollection()).rejects.toThrow('another vector size');
  });
});

describe('pages and reranking', () => {
  const s = shop();
  const pages = [
    page({ title: 'Doprava', kind: 'shipping', text: 'Zásilkovna 79 Kč, kurýr 129 Kč.' }),
    page({ title: 'Vrácení zboží', kind: 'returns', text: 'Do 30 dnů bez udání důvodu.' }),
  ];
  beforeAll(() => index.upsertItems(s, pages.map(pageItem)));

  it('filters by page kind', async () => {
    const hits = await index.search({
      ...s,
      query: 'kolik stojí doprava',
      type: 'page',
      filters: { pageKinds: ['returns'] },
    });
    expect(hits.map((h) => h.pageKind)).toEqual(['returns']);
    expect(hits[0]?.text).toContain('30 dnů');
  });

  it('reorders by rerank score and drops candidates below the threshold', async () => {
    const seen: string[][] = [];
    const reranker: Reranker = {
      id: 'fake',
      async rerank(_query, documents) {
        seen.push(documents);
        return documents.map((d, index) => ({ index, score: d.includes('30 dnů') ? 0.9 : 0.1 }));
      },
    };
    const reranked = createSearchIndex({
      url: QDRANT_URL,
      collection: index.collection.replace(/__fake-256$/, ''),
      embedder: createFakeEmbedder(),
      reranker,
      client,
    });
    const hits = await reranked.search({ ...s, query: 'doprava', type: 'page' });
    expect(seen[0]).toHaveLength(2);
    expect(hits.map((h) => h.title)).toEqual(['Vrácení zboží']);
    expect(hits[0]?.rerankScore).toBe(0.9);
  });
});
