import { connectDatabase, type Database, eq, newId, schema } from '@eshop-chat/db';
import { type AuthDatabase, connectAuthDatabase } from '@eshop-chat/db/auth';
import { endDeletionGrace, testDatabaseUrls } from '@eshop-chat/db/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runRetention } from '../src/retention.ts';

/** The nightly deletion job (ADR 0014) against the test database; the search index is a spy. */
const urls = testDatabaseUrls('worker');
let database: Database;
let authDatabase: AuthDatabase;
const DAY = 24 * 3600 * 1000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);
const HASH = `sha256:${'0'.repeat(64)}`;

beforeAll(async () => {
  database = await connectDatabase({ url: urls.app });
  authDatabase = await connectAuthDatabase({ url: urls.auth });
});
afterAll(async () => {
  await database?.close();
  await authDatabase?.close();
});

const fakeIndex = () => ({ removeSite: vi.fn(async () => {}) });

async function merchant(name = 'Kola') {
  const { user, organization, member } = authDatabase.schema;
  const organizationId = `org_${newId('site').slice(5)}`;
  await authDatabase.db.insert(organization).values({
    id: organizationId,
    name,
    slug: organizationId.toLowerCase(),
    createdAt: new Date(),
  });
  const userId = `usr_${newId('site').slice(5)}`;
  await authDatabase.db.insert(user).values({
    id: userId,
    name,
    email: `${userId.toLowerCase()}@kola.example`,
    emailVerified: true,
    locale: 'cs',
  });
  await authDatabase.db
    .insert(member)
    .values({ id: `mem_${userId}`, organizationId, userId, role: 'owner', createdAt: new Date() });
  const tenantId = await database.syncMerchantTenant(organizationId, name);
  const siteId = newId('site');
  const sourceId = newId('dataSource');
  await database.withTenant(tenantId, async (tx) => {
    await tx.insert(schema.sites).values({
      id: siteId,
      tenantId,
      siteKey: `pk_live_${newId('site')}`,
      allowedOrigins: ['https://kola.example'],
    });
    await tx
      .insert(schema.dataSources)
      .values({ id: sourceId, tenantId, siteId, connectorId: 'feed' });
  });
  return { tenantId, siteId, sourceId, organizationId, userId };
}

type Shop = Awaited<ReturnType<typeof merchant>>;

async function conversation(shop: Shop, lastMessageAt: Date, toolCallAt = lastMessageAt) {
  const id = newId('conversation');
  const messageId = newId('message');
  await database.withTenant(shop.tenantId, async (tx) => {
    await tx.insert(schema.conversations).values({
      id,
      tenantId: shop.tenantId,
      siteId: shop.siteId,
      visitorId: 'v',
      locale: 'cs',
      startedAt: lastMessageAt,
      lastMessageAt,
    });
    await tx.insert(schema.messages).values({
      id: messageId,
      tenantId: shop.tenantId,
      conversationId: id,
      role: 'assistant',
      content: 'Dobrý den',
      status: 'complete',
    });
    await tx.insert(schema.toolCalls).values({
      tenantId: shop.tenantId,
      messageId,
      tool: 'search_products',
      status: 'ok',
      createdAt: toolCallAt,
    });
  });
  return id;
}

async function product(shop: Shop, deletedAt: Date | null, indexedAt: Date | null) {
  const id = newId('product');
  await database.withTenant(shop.tenantId, (tx) =>
    tx.insert(schema.products).values({
      id,
      tenantId: shop.tenantId,
      siteId: shop.siteId,
      sourceId: shop.sourceId,
      externalId: id,
      url: 'https://kola.example/p',
      language: 'cs',
      sourceUpdatedAt: new Date(),
      contentHash: HASH,
      name: 'Kolo',
      priceAmount: 10000,
      priceCurrency: 'CZK',
      priceVatIncluded: true,
      availability: 'in_stock',
      deletedAt,
      indexedAt,
    }),
  );
  return id;
}

const conversationIds = async (shop: Shop) =>
  (
    await database.withTenant(shop.tenantId, (tx) =>
      tx.select({ id: schema.conversations.id }).from(schema.conversations),
    )
  ).map((r) => r.id);
const toolCallCount = async (shop: Shop) =>
  (
    await database.withTenant(shop.tenantId, (tx) =>
      tx.select({ id: schema.toolCalls.id }).from(schema.toolCalls),
    )
  ).length;
const productIds = async (shop: Shop) =>
  (
    await database.withTenant(shop.tenantId, (tx) =>
      tx.select({ id: schema.products.id }).from(schema.products),
    )
  ).map((r) => r.id);

describe('retention', () => {
  it('deletes conversations past each shop’s period, tool calls after 30 days and old removed items', async () => {
    const short = await merchant('Krátká');
    const normal = await merchant('Normální');
    await database.setMerchantRetention(short.organizationId, 30);

    const shortOld = await conversation(short, daysAgo(31));
    const shortNew = await conversation(short, daysAgo(29));
    const normalMid = await conversation(normal, daysAgo(31), daysAgo(31));
    const normalOld = await conversation(normal, daysAgo(181));
    const removedLongAgo = await product(normal, daysAgo(31), daysAgo(31));
    const notYetOutOfIndex = await product(normal, daysAgo(31), null);
    const removedRecently = await product(normal, daysAgo(5), daysAgo(5));
    const live = await product(normal, null, daysAgo(40));

    const summary = await runRetention({ database, authDatabase, index: fakeIndex() });

    expect(await conversationIds(short)).toEqual([shortNew]);
    expect(await conversationIds(normal)).toEqual([normalMid]);
    // The conversation stays, its 31-day-old tool call goes.
    expect(await toolCallCount(normal)).toBe(0);
    expect(await toolCallCount(short)).toBe(1);
    expect((await productIds(normal)).sort()).toEqual(
      [notYetOutOfIndex, removedRecently, live].sort(),
    );
    expect(summary.conversations).toBeGreaterThanOrEqual(2);
    expect(summary.products).toBeGreaterThanOrEqual(1);
    expect(summary.failed).toBe(0);
    for (const gone of [shortOld, normalOld]) {
      expect([...(await conversationIds(short)), ...(await conversationIds(normal))]).not.toContain(
        gone,
      );
    }
    expect(await productIds(normal)).not.toContain(removedLongAgo);
  });
});

describe('shop deletion', () => {
  it('waits for the grace period, then removes the index, the team and every row', async () => {
    const shop = await merchant('Končíme');
    const neighbour = await merchant('Zůstáváme');
    await conversation(shop, daysAgo(1));
    await conversation(neighbour, daysAgo(1));
    expect(await database.scheduleMerchantDeletion(shop.organizationId)).toBeInstanceOf(Date);

    const index = fakeIndex();
    await runRetention({ database, authDatabase, index });
    expect(index.removeSite).not.toHaveBeenCalled();
    expect(await conversationIds(shop)).toHaveLength(1);

    await endDeletionGrace(urls.owner, shop.tenantId);
    const summary = await runRetention({ database, authDatabase, index });
    expect(summary.shopsDeleted).toBe(1);
    expect(summary.accountsDeleted).toBe(1);
    expect(index.removeSite).toHaveBeenCalledWith({ tenantId: shop.tenantId, siteId: shop.siteId });
    expect(index.removeSite).toHaveBeenCalledTimes(1);
    expect(await database.resolveMerchantTenant(shop.organizationId)).toBeUndefined();
    expect(await authDatabase.organizationName(shop.organizationId)).toBeUndefined();
    const { user } = authDatabase.schema;
    expect(await authDatabase.db.select().from(user).where(eq(user.id, shop.userId))).toEqual([]);
    const messagesLeft = await database.withTenant(shop.tenantId, (tx) =>
      tx.select({ id: schema.messages.id }).from(schema.messages),
    );
    expect(messagesLeft).toEqual([]);
    expect(await conversationIds(neighbour)).toHaveLength(1);
    expect(await authDatabase.organizationName(neighbour.organizationId)).toBe('Zůstáváme');
  });

  it('keeps the shop for the next night when the search index fails', async () => {
    const shop = await merchant('Qdrant dole');
    await database.scheduleMerchantDeletion(shop.organizationId);
    await endDeletionGrace(urls.owner, shop.tenantId);
    const broken = { removeSite: vi.fn(async () => Promise.reject(new Error('down'))) };
    const summary = await runRetention({ database, authDatabase, index: broken });
    expect(summary.failed).toBeGreaterThanOrEqual(1);
    expect(await database.resolveMerchantTenant(shop.organizationId)).toMatchObject({
      tenantStatus: 'closed',
    });
    expect(await authDatabase.organizationName(shop.organizationId)).toBe('Qdrant dole');

    await runRetention({ database, authDatabase, index: fakeIndex() });
    expect(await database.resolveMerchantTenant(shop.organizationId)).toBeUndefined();
  });
});
