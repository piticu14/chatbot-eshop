import type { CanonicalPage, CanonicalProduct } from '@eshop-chat/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  connectDatabase,
  type Database,
  deleteItems,
  type ItemOwner,
  listUnindexedPages,
  listUnindexedProducts,
  markIndexed,
  newId,
  resetIndexState,
  savePages,
  saveProducts,
  schema,
} from '../src/index.ts';
import { createTestShop, setTenantStatus } from '../src/testing.ts';
import { APP_URL, OWNER_URL } from './urls.ts';

let database: Database;
beforeAll(async () => {
  database = await connectDatabase({ url: APP_URL });
});
afterAll(() => database?.close());

async function createShop(): Promise<ItemOwner> {
  const { tenantId, siteId } = await createTestShop(OWNER_URL, { allowedOrigins: [] });
  const sourceId = newId('dataSource');
  await database.withTenant(tenantId, (tx) =>
    tx.insert(schema.dataSources).values({ id: sourceId, tenantId, siteId, connectorId: 'feed' }),
  );
  return { tenantId, siteId, sourceId };
}

const product = (externalId: string, hash = '0') =>
  ({
    externalId,
    name: 'Boty',
    url: 'https://shop.example/p',
    price: { amount: 10, currency: 'CZK', vatIncluded: true },
    availability: 'in_stock',
    language: 'cs',
    updatedAt: '2026-12-15T10:00:00Z',
    contentHash: `sha256:${hash.repeat(64)}`,
  }) satisfies CanonicalProduct;

const page = (externalId: string): CanonicalPage => ({
  externalId,
  url: 'https://shop.example/doprava',
  title: 'Doprava',
  kind: 'shipping',
  text: 'Text',
  language: 'cs',
  updatedAt: '2026-12-15T10:00:00Z',
  contentHash: `sha256:${'1'.repeat(64)}`,
});

const waiting = (shop: ItemOwner) =>
  database.withTenant(shop.tenantId, (tx) => listUnindexedProducts(tx, shop.siteId, 100));
const markAll = (shop: ItemOwner, rows: Awaited<ReturnType<typeof waiting>>) =>
  database.withTenant(shop.tenantId, (tx) => markIndexed(tx, 'product', rows));

describe('search index bookkeeping', () => {
  it('lists sites with waiting items, of active shops only, as IDs', async () => {
    const a = await createShop();
    const b = await createShop();
    const quiet = await createShop();
    const closed = await createShop();
    await database.withTenant(a.tenantId, (tx) => saveProducts(tx, a, [product('A')]));
    await database.withTenant(b.tenantId, (tx) => savePages(tx, b, [page('/doprava')]));
    await database.withTenant(closed.tenantId, (tx) => saveProducts(tx, closed, [product('C')]));
    await setTenantStatus(OWNER_URL, closed.tenantId, 'suspended');

    const sites = await database.listUnindexedSites(1000);
    const mine = sites.filter((s) => [a, b, quiet, closed].some((x) => x.tenantId === s.tenantId));
    expect(mine).toHaveLength(2);
    expect(mine).toContainEqual({ tenantId: a.tenantId, siteId: a.siteId });
    expect(mine).toContainEqual({ tenantId: b.tenantId, siteId: b.siteId });
    expect(Object.keys(sites[0] ?? {}).sort()).toEqual(['siteId', 'tenantId']);
  });

  it('marks indexed items, and a second pass finds nothing', async () => {
    const shop = await createShop();
    await database.withTenant(shop.tenantId, (tx) =>
      saveProducts(tx, shop, [product('A'), product('B')]),
    );
    const rows = await waiting(shop);
    expect(rows.map((r) => r.externalId)).toEqual(expect.arrayContaining(['A', 'B']));
    expect(await markAll(shop, rows)).toBe(2);
    expect(await waiting(shop)).toEqual([]);

    // An unchanged sync does not queue anything again.
    await database.withTenant(shop.tenantId, (tx) => saveProducts(tx, shop, [product('A')]));
    expect(await waiting(shop)).toEqual([]);
  });

  it('does not mark an item that changed or was deleted while it was being indexed', async () => {
    const shop = await createShop();
    await database.withTenant(shop.tenantId, (tx) =>
      saveProducts(tx, shop, [product('A'), product('B'), product('C')]),
    );
    const read = await waiting(shop);

    // A sync runs between reading and marking.
    await database.withTenant(shop.tenantId, async (tx) => {
      await saveProducts(tx, shop, [product('A', '2')]);
      await deleteItems(tx, 'product', { siteId: shop.siteId }, ['B']);
    });
    expect(await markAll(shop, read)).toBe(1);
    const again = await waiting(shop);
    expect(again.map((r) => r.externalId).sort()).toEqual(['A', 'B']);
    expect(again.find((r) => r.externalId === 'B')?.deletedAt).toBeInstanceOf(Date);

    // The deleted version marks fine once it is the current one.
    expect(await markAll(shop, again)).toBe(2);
    expect(await waiting(shop)).toEqual([]);
  });

  it('queues a whole site again', async () => {
    const shop = await createShop();
    await database.withTenant(shop.tenantId, async (tx) => {
      await saveProducts(tx, shop, [product('A')]);
      await savePages(tx, shop, [page('/doprava')]);
    });
    await markAll(shop, await waiting(shop));
    await database.withTenant(shop.tenantId, async (tx) =>
      markIndexed(tx, 'page', await listUnindexedPages(tx, shop.siteId, 10)),
    );
    expect(await database.withTenant(shop.tenantId, (tx) => resetIndexState(tx, shop.siteId))).toBe(
      2,
    );
    expect(await waiting(shop)).toHaveLength(1);
  });

  it('sees only the tenant’s own items', async () => {
    const a = await createShop();
    const b = await createShop();
    await database.withTenant(b.tenantId, (tx) => saveProducts(tx, b, [product('B')]));
    // Tenant A asking for tenant B's site gets nothing (RLS), and cannot mark B's rows.
    const fromA = await database.withTenant(a.tenantId, (tx) =>
      listUnindexedProducts(tx, b.siteId, 10),
    );
    expect(fromA).toEqual([]);
    const rowsB = await waiting(b);
    expect(await database.withTenant(a.tenantId, (tx) => markIndexed(tx, 'product', rowsB))).toBe(
      0,
    );
    expect(await waiting(b)).toHaveLength(1);
  });
});
