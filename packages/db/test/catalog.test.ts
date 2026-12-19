import type { CanonicalProduct } from '@eshop-chat/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  connectDatabase,
  createApiKey,
  createSecretBox,
  type Database,
  deleteItems,
  eq,
  type ItemOwner,
  listSourceItems,
  newId,
  saveProducts,
  schema,
} from '../src/index.ts';
import { createTestShop, setTenantStatus } from '../src/testing.ts';
import { APP_URL, OWNER_URL } from './urls.ts';

let database: Database;
let feed: ItemOwner;
let other: ItemOwner;

beforeAll(async () => {
  database = await connectDatabase({ url: APP_URL });
  feed = await createSource();
  other = await createSource();
});
afterAll(() => database?.close());

async function createSource(): Promise<ItemOwner> {
  const { tenantId, siteId } = await createTestShop(OWNER_URL, { allowedOrigins: [] });
  return { tenantId, siteId, sourceId: await addSource(tenantId, siteId) };
}
async function addSource(tenantId: string, siteId: string, nextSyncAt?: Date): Promise<string> {
  const id = newId('dataSource');
  await database.withTenant(tenantId, (tx) =>
    tx
      .insert(schema.dataSources)
      .values({ id, tenantId, siteId, connectorId: 'feed', nextSyncAt: nextSyncAt ?? null }),
  );
  return id;
}

const product = (externalId: string, hash = '0', extra: Partial<CanonicalProduct> = {}) =>
  ({
    externalId,
    name: 'Boty',
    url: 'https://shop.example/p',
    price: { amount: 10, currency: 'CZK', vatIncluded: true },
    availability: 'in_stock',
    language: 'cs',
    updatedAt: '2026-12-15T10:00:00Z',
    contentHash: `sha256:${hash.repeat(64)}`,
    ...extra,
  }) satisfies CanonicalProduct;

const save = async (owner: ItemOwner, ...items: CanonicalProduct[]) =>
  Object.fromEntries(
    await database.withTenant(owner.tenantId, (tx) => saveProducts(tx, owner, items)),
  );
const row = async (owner: ItemOwner, externalId: string) =>
  (
    await database.withTenant(owner.tenantId, (tx) =>
      tx.select().from(schema.products).where(eq(schema.products.externalId, externalId)),
    )
  )[0];
const remove = (owner: ItemOwner, ids: string[], sourceId?: string) =>
  database.withTenant(owner.tenantId, (tx) =>
    deleteItems(tx, 'product', { siteId: owner.siteId, ...(sourceId ? { sourceId } : {}) }, ids),
  );

describe('saveProducts', () => {
  it('writes only what changed, and clears removed fields', async () => {
    expect(await save(feed, product('a', '1', { brand: 'X' }), product('b'))).toEqual({
      a: 'added',
      b: 'added',
    });
    const before = [await row(feed, 'a'), await row(feed, 'b')];
    expect(await save(feed, product('a', '2'), product('b'))).toEqual({
      a: 'changed',
      b: 'unchanged',
    });
    expect(await row(feed, 'a')).toMatchObject({ id: before[0]?.id, brand: null });
    expect(await row(feed, 'b')).toEqual(before[1]);
  });

  it('asks for a new index entry after a change and a deletion', async () => {
    await save(feed, product('idx'));
    const markIndexed = () =>
      database.withTenant(feed.tenantId, (tx) =>
        tx.update(schema.products).set({ indexedAt: new Date() }),
      );
    await markIndexed();
    await save(feed, product('idx', '3'));
    expect((await row(feed, 'idx'))?.indexedAt).toBeNull();
    await markIndexed();
    await remove(feed, ['idx']);
    expect(await row(feed, 'idx')).toMatchObject({ indexedAt: null, deletedAt: expect.any(Date) });
  });

  it('keeps the first source as owner until the item is deleted', async () => {
    const push = { ...feed, sourceId: await addSource(feed.tenantId, feed.siteId) };
    await save(feed, product('own'));
    await save(push, product('own', '4'));
    expect((await row(feed, 'own'))?.sourceId).toBe(feed.sourceId);
    expect(await remove(feed, ['own'], push.sourceId)).toBe(0);
    expect(await remove(feed, ['own'], feed.sourceId)).toBe(1);
    expect(await save(push, product('own', '4'))).toEqual({ own: 'added' });
    expect(await row(feed, 'own')).toMatchObject({ sourceId: push.sourceId, deletedAt: null });
  });

  it('stores text that Postgres would refuse', async () => {
    await save(feed, product('odd', '5', { name: 'A\0\ud800B', attributes: { x: '\0\udc00' } }));
    expect(await row(feed, 'odd')).toMatchObject({ name: 'A�B', attributes: { x: '�' } });
  });

  it("never touches another shop's item with the same ID", async () => {
    await save(feed, product('same', '6', { name: 'Ours' }));
    await save(other, product('same', '7', { name: 'Theirs' }));
    await remove(other, ['same']);
    expect(await row(feed, 'same')).toMatchObject({ name: 'Ours', deletedAt: null });
    await expect(save({ ...feed, tenantId: other.tenantId }, product('x'))).rejects.toThrow();
  });

  it('lists only current items of one source', async () => {
    const owner = await createSource();
    await save(owner, product('1'), product('2'));
    await save({ ...owner, sourceId: await addSource(owner.tenantId, owner.siteId) }, product('3'));
    await remove(owner, ['2']);
    const ids = await database.withTenant(owner.tenantId, (tx) =>
      listSourceItems(tx, 'product', owner),
    );
    expect(ids).toEqual(['1']);
  });
});

describe('lookups before a tenant is known', () => {
  it('finds an API key until it is revoked, and stores only its hash', async () => {
    const { id, key } = await database.withTenant(feed.tenantId, (tx) => createApiKey(tx, feed));
    const second = await database.withTenant(feed.tenantId, (tx) => createApiKey(tx, feed));
    const found = await database.resolveApiKey(key);
    expect(found).toMatchObject({
      tenantId: feed.tenantId,
      siteId: feed.siteId,
      tenantStatus: 'active',
    });
    expect((await database.resolveApiKey(second.key))?.sourceId).toBe(found?.sourceId);
    expect(await database.resolveApiKey(`${key}x`)).toBeUndefined();

    const rows = await database.withTenant(feed.tenantId, (tx) => tx.select().from(schema.apiKeys));
    expect(JSON.stringify(rows)).not.toContain(key);
    await database.withTenant(feed.tenantId, (tx) =>
      tx.update(schema.apiKeys).set({ revokedAt: new Date() }).where(eq(schema.apiKeys.id, id)),
    );
    expect(await database.resolveApiKey(key)).toBeUndefined();
  });

  it('lists due sources of active shops only', async () => {
    const past = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    const due = await addSource(feed.tenantId, feed.siteId, past(1));
    const longer = await addSource(other.tenantId, other.siteId, past(5));
    await addSource(feed.tenantId, feed.siteId, new Date(Date.now() + 60_000));
    const closed = await createTestShop(OWNER_URL, { allowedOrigins: [] });
    await addSource(closed.tenantId, closed.siteId, past(9));
    await setTenantStatus(OWNER_URL, closed.tenantId, 'suspended');

    expect(await database.listDueSources(10)).toEqual([
      { tenantId: other.tenantId, sourceId: longer },
      { tenantId: feed.tenantId, sourceId: due },
    ]);
    expect(await database.listDueSources(1)).toHaveLength(1);
  });
});

describe('createSecretBox', () => {
  const key = Buffer.alloc(32, 1).toString('base64');
  const box = createSecretBox(key);

  it('round-trips, with different output each time', () => {
    const text = box.encrypt({ url: 'https://x' }, 'src_1');
    expect(text).not.toContain('https');
    expect(box.encrypt({ url: 'https://x' }, 'src_1')).not.toBe(text);
    expect(box.decrypt(text, 'src_1')).toEqual({ url: 'https://x' });
  });

  it('refuses another row, another key and changed text', () => {
    const text = box.encrypt({ a: 1 }, 'src_1');
    const changed = Buffer.from(text.slice(3), 'base64url');
    changed[changed.length - 1] = (changed.at(-1) ?? 0) ^ 1;
    expect(() => box.decrypt(text, 'src_2')).toThrow();
    expect(() =>
      createSecretBox(Buffer.alloc(32, 2).toString('base64')).decrypt(text, 'src_1'),
    ).toThrow();
    expect(() => box.decrypt(`v1.${changed.toString('base64url')}`, 'src_1')).toThrow();
    expect(() => box.decrypt('v1.AAAA', 'src_1')).toThrow('Unknown secret format');
    expect(() => createSecretBox('c2hvcnQ=')).toThrow('32 bytes');
  });

  it('hashes the same value the same way, per key and purpose, without the value in it', () => {
    const ref = box.hash('tenant_1:cust-1001', 'customer-ref');
    expect(ref).toMatch(/^[0-9a-f]{64}$/);
    expect(box.hash('tenant_1:cust-1001', 'customer-ref')).toBe(ref);
    expect(box.hash('tenant_2:cust-1001', 'customer-ref')).not.toBe(ref);
    expect(box.hash('tenant_1:cust-1001', 'other')).not.toBe(ref);
    expect(
      createSecretBox(Buffer.alloc(32, 2).toString('base64')).hash(
        'tenant_1:cust-1001',
        'customer-ref',
      ),
    ).not.toBe(ref);
  });
});
