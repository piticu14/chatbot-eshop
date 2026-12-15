import { FetchError, type SafeFetch } from '@eshop-chat/connectors';
import { type Recording, replay } from '@eshop-chat/connectors/testkit';
import {
  asc,
  connectDatabase,
  createSecretBox,
  type Database,
  eq,
  saveProducts,
  schema,
} from '@eshop-chat/db';
import {
  createTestShop,
  setTenantStatus,
  type TestShop,
  testDatabaseUrls,
} from '@eshop-chat/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addSource } from '../src/sources.ts';
import { type SyncRequest, syncSource } from '../src/sync.ts';

const urls = testDatabaseUrls('worker');
const secrets = createSecretBox(Buffer.alloc(32, 7).toString('base64'));
const FEED = 'https://shop.example/feed.ndjson?token=feed-secret';
const config = { url: FEED, format: 'json' };
const signal = new AbortController().signal;

let database: Database;
let shop: TestShop;
let sourceId: string;
beforeAll(async () => {
  database = await connectDatabase({ url: urls.app });
});
afterAll(() => database?.close());
beforeEach(async () => {
  shop = await createTestShop(urls.owner, { allowedOrigins: [] });
  sourceId = await addSource({ database, secrets }, shop, {
    connectorId: 'feed',
    config,
    schedule: '6h',
  });
});

const item = (id: string, price = 100) => ({
  externalId: id,
  name: `Boty ${id}`,
  url: `https://shop.example/p/${id}`,
  price: { amount: price, currency: 'CZK', vatIncluded: true },
  availability: 'in_stock',
});
const ndjson = (...items: object[]) => items.map((i) => JSON.stringify(i)).join('\n');
const feed = (...items: object[]): Recording => ({ [FEED]: { body: ndjson(...items) } });
const sync = (recording: Recording | SafeFetch, extra: Partial<SyncRequest> = {}) =>
  syncSource(
    {
      database,
      secrets,
      fetch: typeof recording === 'function' ? recording : replay(recording),
      waitForHost: async () => {},
    },
    { tenantId: shop.tenantId, sourceId, signal, ...extra },
  );
const rows = (tenantId = shop.tenantId) =>
  database.withTenant(tenantId, (tx) =>
    tx.select().from(schema.products).orderBy(asc(schema.products.externalId)),
  );
const alive = async () => (await rows()).filter((r) => !r.deletedAt).map((r) => r.externalId);
const source = async () =>
  (
    await database.withTenant(shop.tenantId, (tx) =>
      tx.select().from(schema.dataSources).where(eq(schema.dataSources.id, sourceId)),
    )
  )[0];

describe('syncSource', () => {
  it('adds products, and writes nothing when the data is unchanged', async () => {
    const data = feed(item('a'), item('b'), item('c'));
    expect(await sync(data)).toMatchObject({ status: 'ok', added: 3 });
    const before = await rows();
    expect(await sync(data)).toMatchObject({ added: 0, changed: 0, deleted: 0, unchanged: 3 });
    expect(await rows()).toEqual(before);
  });

  it('updates changed products and removes missing ones', async () => {
    await sync(feed(item('a'), item('b'), item('c')));
    expect(await sync(feed(item('a', 90), item('b')))).toMatchObject({
      changed: 1,
      deleted: 1,
      unchanged: 1,
    });
    expect(await alive()).toEqual(['a', 'b']);
    expect((await rows())[0]?.priceAmount).toBe(90);
    expect(await sync(feed(item('a', 90), item('b'), item('c')))).toMatchObject({ added: 1 });
    expect(await alive()).toEqual(['a', 'b', 'c']);
  });

  it('skips an unchanged feed and remembers its ETag', async () => {
    const tagged = { [FEED]: { headers: { etag: '"1"' }, body: ndjson(item('a')) } };
    await sync(tagged);
    expect(await sync(tagged)).toMatchObject({ status: 'unchanged' });
    expect(await source()).toMatchObject({ lastStatus: 'unchanged', syncState: { etag: '"1"' } });
  });

  it('keeps everything when over half is missing, until a person confirms', async () => {
    await sync(feed(item('a'), item('b'), item('c')));
    const small = { [FEED]: { headers: { etag: '"small"' }, body: ndjson(item('a', 50)) } };
    // Twice: the held feed must not count as "already seen".
    for (let i = 0; i < 2; i++) {
      expect(await sync(small)).toMatchObject({ status: 'held', held: 2, deleted: 0 });
    }
    expect(await alive()).toEqual(['a', 'b', 'c']);
    expect((await rows())[0]?.priceAmount).toBe(50);
    expect((await source())?.lastMessage).toContain('2 items are missing');
    expect(await sync(small, { confirmDeletions: true })).toMatchObject({
      status: 'ok',
      deleted: 2,
    });
    expect(await alive()).toEqual(['a']);
  });

  it('holds an empty feed too', async () => {
    const xml = await addSource({ database, secrets }, shop, {
      connectorId: 'feed',
      config: { url: 'https://shop.example/h.xml', format: 'heureka' },
    });
    const one = `<SHOPITEM><ITEM_ID>1</ITEM_ID><PRODUCTNAME>A</PRODUCTNAME><URL>https://shop.example/1</URL><PRICE_VAT>10</PRICE_VAT></SHOPITEM>`;
    const run = (body: string) =>
      sync({ 'https://shop.example/h.xml': { body } }, { sourceId: xml });
    expect(await run(`<SHOP>${one}</SHOP>`)).toMatchObject({ added: 1 });
    expect(await run('<SHOP></SHOP>')).toMatchObject({ status: 'held', held: 1 });
  });

  it.each<[string, Recording | SafeFetch, string]>([
    ['an error page', { [FEED]: { body: '<html>Maintenance</html>' } }, 'Not an NDJSON feed'],
    ['HTTP 500', { [FEED]: { status: 500 } }, 'shop.example answered with HTTP 500'],
    ['only unreadable items', feed({ externalId: 'a' }), 'None of the 1 items'],
    [
      'a connection cut in the middle',
      async () => ({
        status: 200,
        headers: {},
        url: FEED,
        discard: () => {},
        body: (async function* () {
          yield Buffer.from(`${ndjson(item('a'))}\n`);
          throw new FetchError('unreachable', 'The connection to shop.example failed');
        })(),
      }),
      'The connection to shop.example failed',
    ],
  ])('deletes nothing after %s, and says why', async (_name, broken, message) => {
    await sync(feed(item('a'), item('b'), item('c')));
    await expect(sync(broken)).rejects.toThrow();
    expect(await alive()).toEqual(['a', 'b', 'c']);
    const row = await source();
    expect(row?.lastStatus).toBe('failed');
    expect(row?.lastMessage).toContain(message);
    expect(row?.lastMessage).not.toContain('feed-secret');
  });

  it('keeps a product whose entry is temporarily broken', async () => {
    await sync(feed(item('a'), item('b'), item('c')));
    const broken = { ...item('b'), price: 'ask us' };
    expect(await sync(feed(item('a'), broken, item('c')))).toMatchObject({
      skipped: 1,
      deleted: 0,
    });
    expect(await alive()).toEqual(['a', 'b', 'c']);
  });

  it('stays stable when the feed repeats an ID', async () => {
    const data = feed(item('a', 1), item('a', 2));
    expect(await sync(data)).toMatchObject({ added: 1, skipped: 1 });
    expect(await sync(data)).toMatchObject({ changed: 0, unchanged: 1 });
  });

  it('never deletes what another source or shop added', async () => {
    const other = await createTestShop(urls.owner, { allowedOrigins: [] });
    const otherSource = await addSource({ database, secrets }, other, {
      connectorId: 'feed',
      config,
    });
    await sync(feed(item('a'), item('z')), { tenantId: other.tenantId, sourceId: otherSource });
    const push = await addSource({ database, secrets }, shop, { connectorId: 'feed', config });
    await database.withTenant(shop.tenantId, (tx) =>
      saveProducts(tx, { ...shop, sourceId: push }, [
        {
          ...item('pushed'),
          availability: 'in_stock',
          language: 'cs',
          updatedAt: new Date().toISOString(),
          contentHash: `sha256:${'0'.repeat(64)}`,
        },
      ]),
    );
    await sync(feed(item('a'), item('b'), item('c')));
    await sync(feed(item('a'), item('b')));
    expect(await alive()).toEqual(['a', 'b', 'pushed']);
    expect((await rows(other.tenantId)).filter((r) => !r.deletedAt)).toHaveLength(2);
    // Another shop's source ID finds nothing.
    expect(await sync(feed(), { sourceId: otherSource })).toBeUndefined();
  });

  it('plans the next sync, but not while a retry will follow', async () => {
    const hours = async () =>
      ((await source())?.nextSyncAt?.getTime() ?? 0) / 3_600_000 - Date.now() / 3_600_000;
    expect(await hours()).toBeLessThanOrEqual(0);
    await expect(sync({}, { isLastAttempt: false })).rejects.toThrow();
    expect(await hours()).toBeLessThanOrEqual(0);
    await expect(sync({}, { isLastAttempt: true })).rejects.toThrow();
    expect(await hours()).toBeCloseTo(6, 1);
  });

  it('stays due after a shutdown', async () => {
    const stopped = AbortSignal.abort(new Error('stopped'));
    await expect(sync(feed(item('a')), { signal: stopped })).rejects.toThrow('stopped');
    expect(await source()).toMatchObject({ lastStatus: null, lastSyncAt: null });
  });

  it('does nothing for a suspended shop', async () => {
    await setTenantStatus(urls.owner, shop.tenantId, 'suspended');
    expect(await sync(feed(item('a')))).toBeUndefined();
    expect(await rows()).toEqual([]);
  });

  it('stores pages from the crawler', async () => {
    const id = await addSource({ database, secrets }, shop, {
      connectorId: 'crawler',
      config: { siteUrl: 'https://shop.example', include: ['/doprava'] },
    });
    const page = {
      headers: { 'content-type': 'text/html' },
      body: `<html lang="cs"><main><h1>Doprava</h1><p>${'PPL stojí 99 Kč. '.repeat(10)}</p></main></html>`,
    };
    const site = { 'https://shop.example/doprava': page };
    expect(await sync(site, { sourceId: id })).toMatchObject({ added: 1 });
    expect(await sync(site, { sourceId: id })).toMatchObject({
      added: 0,
      changed: 0,
      unchanged: 1,
    });
    const pages = await database.withTenant(shop.tenantId, (tx) => tx.select().from(schema.pages));
    expect(pages).toMatchObject([{ kind: 'shipping', title: 'Doprava', sourceId: id }]);
  });
});

describe('addSource', () => {
  it('encrypts the settings', async () => {
    const stored = (await source())?.configEncrypted ?? '';
    expect(stored).not.toContain('shop.example');
    expect(secrets.decrypt(stored, sourceId)).toEqual(config);
  });

  it.each([
    [{ connectorId: 'push', config: {} }, 'cannot be synced|not a source'],
    [{ connectorId: 'feed', config: { url: 'file:///etc/passwd', format: 'json' } }, 'url'],
    [{ connectorId: 'crawler', config: { siteUrl: 'https://shop.example' } }, 'include'],
    [{ connectorId: 'feed', config, schedule: '5m' }, 'schedule'],
    [{ connectorId: 'feed', config, schedule: 'hourly' }, 'schedule'],
  ])('rejects %j', async (input, message) => {
    await expect(addSource({ database, secrets }, shop, input)).rejects.toThrow(
      new RegExp(message),
    );
  });
});
