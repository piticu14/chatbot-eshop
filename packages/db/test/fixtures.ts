import { newId } from '../src/ids.ts';
import * as schema from '../src/schema.ts';
import { type Db, runWithTenant } from '../src/tenant-scope.ts';

export interface TenantFixture {
  tenantId: string;
  siteId: string;
  siteKey: string;
  conversationId: string;
  messageId: string;
  sourceId: string;
}

const HASH = `sha256:${'0'.repeat(64)}`;

/** Valid rows for every tenant table, pointing to `f`'s parents and owned by `tenantId`. */
export function rowsFor(f: TenantFixture, tenantId = f.tenantId) {
  const owner = { tenantId, siteId: f.siteId };
  const synced = {
    externalId: newId('product'),
    url: 'https://shop.example/x',
    language: 'cs',
    sourceUpdatedAt: new Date(),
    contentHash: HASH,
  };
  return {
    sites: { tenantId, siteKey: `pk_live_${newId('site')}` },
    data_sources: { ...owner, connectorId: 'feed' },
    api_keys: { ...owner, sourceId: f.sourceId, keyHash: newId('apiKey'), hint: 'abcd' },
    products: {
      ...owner,
      sourceId: f.sourceId,
      ...synced,
      name: 'Boty',
      priceAmount: 2290.5,
      priceCurrency: 'CZK',
      priceVatIncluded: true,
      availability: 'in_stock' as const,
    },
    pages: {
      ...owner,
      ...synced,
      sourceId: f.sourceId,
      title: 'Doprava',
      kind: 'shipping' as const,
      text: 'Text',
    },
    conversations: { ...owner, visitorId: 'visitor', locale: 'cs' },
    messages: {
      tenantId,
      conversationId: f.conversationId,
      role: 'user' as const,
      content: 'Ahoj',
      status: 'complete' as const,
    },
    tool_calls: {
      tenantId,
      messageId: f.messageId,
      tool: 'search_products',
      status: 'ok' as const,
    },
    usage_daily: { ...owner, date: '2026-12-01' },
    budget_alerts: { tenantId, month: '2026-12-01', level: 80, spentUsd: 8, budgetUsd: 10 },
  };
}

/** Creates a tenant with at least one row in every table, as the owner. */
export async function createTenant(ownerDb: Db): Promise<TenantFixture> {
  const f: TenantFixture = {
    tenantId: newId('tenant'),
    siteId: newId('site'),
    siteKey: `pk_live_${newId('site')}`,
    conversationId: newId('conversation'),
    messageId: newId('message'),
    sourceId: newId('dataSource'),
  };
  const rows = rowsFor(f);
  await runWithTenant(ownerDb, f.tenantId, async (tx) => {
    await tx.insert(schema.tenants).values({ id: f.tenantId, name: 'Shop' });
    await tx.insert(schema.sites).values({
      ...rows.sites,
      id: f.siteId,
      siteKey: f.siteKey,
      siteSecretEncrypted: 'ciphertext',
      allowedOrigins: ['https://shop.example'],
    });
    await tx.insert(schema.dataSources).values({ ...rows.data_sources, id: f.sourceId });
    await tx.insert(schema.apiKeys).values(rows.api_keys);
    await tx.insert(schema.products).values(rows.products);
    await tx.insert(schema.pages).values(rows.pages);
    await tx.insert(schema.conversations).values({ ...rows.conversations, id: f.conversationId });
    await tx.insert(schema.messages).values({ ...rows.messages, id: f.messageId });
    await tx.insert(schema.toolCalls).values(rows.tool_calls);
    await tx.insert(schema.usageDaily).values(rows.usage_daily);
    await tx.insert(schema.budgetAlerts).values(rows.budget_alerts);
  });
  return f;
}

/** The operator dashboard's views (B-11), tested in metrics.test.ts. */
export const METRICS_VIEWS = ['metrics_answers', 'metrics_budget', 'metrics_usage_daily'];
