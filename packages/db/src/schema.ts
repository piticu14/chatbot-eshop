import {
  type Availability,
  AvailabilitySchema,
  type CanonicalProduct,
  type CanonicalVariant,
  PAGE_KINDS,
} from '@eshop-chat/contracts';
import { type SQL, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgPolicy,
  pgRole,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';
import { newId } from './ids.ts';

/**
 * Track B database (guide §5.2, ADR 0005). Rules for every table:
 * - `tenant_id` plus `tenantIsolation()`; FORCE RLS and grants go in a custom migration.
 * - References between tenant tables include `tenant_id`. Postgres skips RLS when it checks foreign
 *   keys and unique constraints, so an ID-only reference could point to another tenant's row.
 * `test/isolation.test.ts` fails for a table that misses any of this.
 */

/**
 * Runs the lookups that work before a tenant is known: `resolve_site()`, `resolve_api_key()` and
 * `list_due_sources()`. It can read only the few columns those functions need.
 */
export const resolverRole = pgRole('chat_resolver').existing();
/**
 * Owns `sync_merchant_tenant()` (B-12): creates the tenant of a new merchant organisation, or renames
 * it. It can write merchant tenants only, never budgets or status after creation.
 */
export const tenantWriterRole = pgRole('chat_tenant_writer').existing();
/** Owns the metrics_* views for the operator dashboard (B-11); reads number columns only. */
export const metricsOwnerRole = pgRole('chat_metrics_owner').existing();
const metricsRead = pgPolicy('metrics_read', {
  for: 'select',
  to: metricsOwnerRole,
  using: sql`true`,
});

/** Without a tenant the setting is NULL or '', so nothing matches. USING also checks new rows. */
const tenantIsolation = (column: AnyPgColumn) =>
  pgPolicy('tenant_isolation', {
    for: 'all',
    using: sql`${column} = (select current_setting('app.tenant_id', true))`,
  });

const oneOf = (name: string, column: AnyPgColumn, values: readonly string[]) =>
  check(name, sql`${column} in (${sql.raw(values.map((v) => `'${v}'`).join(', '))})`);

const at = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => at('created_at').notNull().defaultNow();
const updatedAt = () =>
  at('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const emptyArray: SQL = sql`'{}'::text[]`;

const AVAILABILITIES = AvailabilitySchema.options as [Availability, ...Availability[]];
/** `held`: saved, but deletions wait for a check because over half of the items were missing. */
export const SYNC_STATUSES = ['ok', 'unchanged', 'held', 'failed'] as const;
export const TENANT_STATUSES = ['active', 'suspended', 'closed'] as const;
/** Conversation retention a merchant may choose (data-protection §5; owner decision 2026-12-14). */
export const RETENTION_DAYS_MIN = 30;
export const RETENTION_DAYS_MAX = 180;
/** Tool-call logs, removed products and pages (data-protection §5). */
export const TOOL_CALL_RETENTION_DAYS = 30;
/** Owner decision 2026-12-21: a deleted shop can be restored for 14 days. */
export const SHOP_DELETION_GRACE_DAYS = 14;
export const MESSAGE_ROLES = ['user', 'assistant'] as const;
export const MESSAGE_STATUSES = ['pending', 'complete', 'cancelled', 'error'] as const;
export const FEEDBACK_VALUES = ['up', 'down'] as const;
export const TOOL_CALL_STATUSES = ['ok', 'error'] as const;

export const tenants = pgTable(
  'tenants',
  {
    id: text().primaryKey(),
    name: text().notNull(),
    plan: text().notNull().default('pilot'),
    /** NULL: use DEFAULT_TENANT_MONTHLY_BUDGET_USD (B-08). */
    monthlyBudgetUsd: numeric('monthly_budget_usd', { precision: 10, scale: 2, mode: 'number' }),
    status: text({ enum: TENANT_STATUSES }).notNull().default('active'),
    /**
     * The merchant organisation (Better Auth, schema `auth`) that owns this tenant (B-12). NULL for
     * tenants the operator made (demo shop, tests).
     */
    organizationId: text('organization_id').unique(),
    /**
     * Days after the last message before a conversation is deleted (data-protection §5). A merchant
     * may choose a shorter period, never a longer one.
     */
    retentionDays: integer('retention_days').notNull().default(RETENTION_DAYS_MAX),
    /** Set when the merchant deleted the shop (status `closed`): everything goes after this time. */
    deleteAfter: at('delete_after'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    oneOf('tenants_status_check', t.status, TENANT_STATUSES),
    check(
      'tenants_retention_days_check',
      sql`${t.retentionDays} between ${sql.raw(String(RETENTION_DAYS_MIN))} and ${sql.raw(String(RETENTION_DAYS_MAX))}`,
    ),
    tenantIsolation(t.id),
    pgPolicy('resolver_read', { for: 'select', to: resolverRole, using: sql`true` }),
    pgPolicy('tenant_writer', {
      for: 'all',
      to: tenantWriterRole,
      using: sql`${t.organizationId} is not null`,
      withCheck: sql`${t.organizationId} is not null`,
    }),
    metricsRead,
  ],
);

export const sites = pgTable(
  'sites',
  {
    id: text()
      .primaryKey()
      .$defaultFn(() => newId('site')),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    /** Public identifier in the script tag, `pk_live_…`. Not a secret. */
    siteKey: text('site_key').notNull().unique(),
    /**
     * Encrypted, not hashed: verifying the shop's HMAC signature needs the secret itself (B-10).
     * Never store plaintext here.
     */
    siteSecretEncrypted: text('site_secret_encrypted'),
    allowedOrigins: text('allowed_origins').array().notNull().default(emptyArray),
    defaultLocale: text('default_locale').notNull().default('cs'),
    settings: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    capabilities: text().array().notNull().default(emptyArray),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('sites_tenant_id_id_unique').on(t.tenantId, t.id),
    tenantIsolation(t.tenantId),
    pgPolicy('resolver_read', { for: 'select', to: resolverRole, using: sql`true` }),
  ],
);

const siteReference = (name: string, t: { tenantId: AnyPgColumn; siteId: AnyPgColumn }) =>
  foreignKey({
    name,
    columns: [t.tenantId, t.siteId],
    foreignColumns: [sites.tenantId, sites.id],
  }).onDelete('cascade');

export const dataSources = pgTable(
  'data_sources',
  {
    id: text()
      .primaryKey()
      .$defaultFn(() => newId('dataSource')),
    tenantId: text('tenant_id').notNull(),
    siteId: text('site_id').notNull(),
    connectorId: text('connector_id').notNull(),
    /** Encrypted JSON (may hold tokens), see `secrets.ts`. Never store plaintext here. */
    configEncrypted: text('config_encrypted'),
    /** Time between syncs: "30m", "6h", "1d". NULL: only on request (push sources). */
    schedule: text(),
    /** When the next scheduled sync is due. NULL: never. */
    nextSyncAt: at('next_sync_at'),
    /** The adapter's notes from the last complete sync, such as the feed's ETag. */
    syncState: jsonb('sync_state').$type<Record<string, string>>(),
    lastSyncAt: at('last_sync_at'),
    lastStatus: text('last_status', { enum: SYNC_STATUSES }),
    /** Why the last sync failed or was held, safe to show to the merchant. */
    lastMessage: text('last_message'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    siteReference('data_sources_site_fk', t),
    unique('data_sources_site_id_unique').on(t.tenantId, t.siteId, t.id),
    index('data_sources_due_idx').on(t.nextSyncAt),
    oneOf('data_sources_last_status_check', t.lastStatus, SYNC_STATUSES),
    tenantIsolation(t.tenantId),
    pgPolicy('resolver_read', { for: 'select', to: resolverRole, using: sql`true` }),
  ],
);

/** NO ACTION: a source cannot be removed while it still owns items, so none are orphaned. */
const sourceReference = (
  name: string,
  t: { tenantId: AnyPgColumn; siteId: AnyPgColumn; sourceId: AnyPgColumn },
) =>
  foreignKey({
    name,
    columns: [t.tenantId, t.siteId, t.sourceId],
    foreignColumns: [dataSources.tenantId, dataSources.siteId, dataSources.id],
  });

/** Secret keys for the push API (guide §5.4). One key belongs to one push source of one site. */
export const apiKeys = pgTable(
  'api_keys',
  {
    id: text()
      .primaryKey()
      .$defaultFn(() => newId('apiKey')),
    tenantId: text('tenant_id').notNull(),
    siteId: text('site_id').notNull(),
    sourceId: text('source_id').notNull(),
    /** sha256 of the key. The key has 256 random bits, so a slow password hash adds nothing. */
    keyHash: text('key_hash').notNull().unique(),
    /** The last characters, so a merchant can tell keys apart. */
    hint: text().notNull(),
    revokedAt: at('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [
    siteReference('api_keys_site_fk', t),
    sourceReference('api_keys_source_fk', t),
    tenantIsolation(t.tenantId),
    pgPolicy('resolver_read', { for: 'select', to: resolverRole, using: sql`true` }),
  ],
);

/** Columns shared by synced catalogue items. `sourceUpdatedAt` is the canonical `updatedAt`. */
const syncedColumns = () => ({
  tenantId: text('tenant_id').notNull(),
  siteId: text('site_id').notNull(),
  /** The source that added the item. Only its syncs may delete it. */
  sourceId: text('source_id'),
  externalId: text('external_id').notNull(),
  url: text().notNull(),
  language: text().notNull(),
  sourceUpdatedAt: at('source_updated_at').notNull(),
  contentHash: text('content_hash').notNull(),
  /** NULL after every change or deletion: the search index must be updated (B-06). */
  indexedAt: at('indexed_at'),
  deletedAt: at('deleted_at'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const products = pgTable(
  'products',
  {
    id: text()
      .primaryKey()
      .$defaultFn(() => newId('product')),
    ...syncedColumns(),
    groupId: text('group_id'),
    sku: text(),
    ean: text(),
    name: text().notNull(),
    description: text(),
    imageUrl: text('image_url'),
    priceAmount: numeric('price_amount', { precision: 14, scale: 4, mode: 'number' }).notNull(),
    priceCurrency: text('price_currency').notNull(),
    priceVatIncluded: boolean('price_vat_included').notNull(),
    originalPrice: jsonb('original_price').$type<CanonicalProduct['originalPrice']>(),
    availability: text({ enum: AVAILABILITIES }).notNull(),
    deliveryDays: integer('delivery_days'),
    availableFrom: date('available_from'),
    brand: text(),
    categoryPath: text('category_path').array(),
    attributes: jsonb().$type<Record<string, string>>(),
    variants: jsonb().$type<CanonicalVariant[]>(),
  },
  (t) => [
    unique('products_external_id_unique').on(t.tenantId, t.siteId, t.externalId),
    siteReference('products_site_fk', t),
    sourceReference('products_source_fk', t),
    index('products_source_idx').on(t.tenantId, t.sourceId),
    index('products_group_idx').on(t.tenantId, t.siteId, t.groupId),
    // Small: only items waiting for the search index (B-06).
    index('products_unindexed_idx').on(t.tenantId, t.siteId).where(sql`${t.indexedAt} is null`),
    oneOf('products_availability_check', t.availability, AVAILABILITIES),
    tenantIsolation(t.tenantId),
    // list_unindexed_sites() reads tenant_id, site_id and indexed_at only (column grants).
    pgPolicy('resolver_read', { for: 'select', to: resolverRole, using: sql`true` }),
  ],
);

export const pages = pgTable(
  'pages',
  {
    id: text()
      .primaryKey()
      .$defaultFn(() => newId('page')),
    ...syncedColumns(),
    title: text().notNull(),
    kind: text({ enum: PAGE_KINDS }).notNull(),
    text: text().notNull(),
    headingPath: text('heading_path').array(),
  },
  (t) => [
    unique('pages_external_id_unique').on(t.tenantId, t.siteId, t.externalId),
    siteReference('pages_site_fk', t),
    sourceReference('pages_source_fk', t),
    index('pages_source_idx').on(t.tenantId, t.sourceId),
    index('pages_unindexed_idx').on(t.tenantId, t.siteId).where(sql`${t.indexedAt} is null`),
    oneOf('pages_kind_check', t.kind, PAGE_KINDS),
    tenantIsolation(t.tenantId),
    pgPolicy('resolver_read', { for: 'select', to: resolverRole, using: sql`true` }),
  ],
);

export const conversations = pgTable(
  'conversations',
  {
    id: text()
      .primaryKey()
      .$defaultFn(() => newId('conversation')),
    tenantId: text('tenant_id').notNull(),
    siteId: text('site_id').notNull(),
    visitorId: text('visitor_id').notNull(),
    /** Keyed hash only, never the shop's raw customer ID (data-protection §6). */
    customerRef: text('customer_ref'),
    locale: text().notNull(),
    startedAt: at('started_at').notNull().defaultNow(),
    lastMessageAt: at('last_message_at').notNull().defaultNow(),
  },
  (t) => [
    unique('conversations_tenant_id_id_unique').on(t.tenantId, t.id),
    siteReference('conversations_site_fk', t),
    index('conversations_visitor_idx').on(t.tenantId, t.siteId, t.visitorId),
    // Retention job: 180 days after the last message.
    index('conversations_last_message_idx').on(t.tenantId, t.lastMessageAt),
    tenantIsolation(t.tenantId),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: text()
      .primaryKey()
      .$defaultFn(() => newId('message')),
    conversationId: text('conversation_id').notNull(),
    tenantId: text('tenant_id').notNull(),
    role: text({ enum: MESSAGE_ROLES }).notNull(),
    content: text().notNull(),
    sources: jsonb().$type<unknown[]>(),
    model: text(),
    inputTokens: integer('input_tokens'),
    cachedTokens: integer('cached_tokens'),
    outputTokens: integer('output_tokens'),
    costUsd: numeric('cost_usd', { precision: 10, scale: 6, mode: 'number' }),
    /** Where Claude ran the answer (`usage.inference_geo`, ADR 0004). */
    inferenceGeo: text('inference_geo'),
    /** Routing, tool rounds, stop reason and post-check findings of the answer (B-07). */
    diagnostics: jsonb().$type<Record<string, unknown>>(),
    latencyMs: integer('latency_ms'),
    ttftMs: integer('ttft_ms'),
    status: text({ enum: MESSAGE_STATUSES }).notNull(),
    errorCode: text('error_code'),
    feedback: text({ enum: FEEDBACK_VALUES }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('messages_tenant_id_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'messages_conversation_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }).onDelete('cascade'),
    index('messages_conversation_idx').on(t.tenantId, t.conversationId, t.createdAt),
    // The budget check reserves a ceiling for every answer still running (B-08).
    index('messages_pending_idx').on(t.tenantId, t.createdAt).where(sql`${t.status} = 'pending'`),
    oneOf('messages_role_check', t.role, MESSAGE_ROLES),
    oneOf('messages_status_check', t.status, MESSAGE_STATUSES),
    oneOf('messages_feedback_check', t.feedback, FEEDBACK_VALUES),
    tenantIsolation(t.tenantId),
    metricsRead,
  ],
);

export const toolCalls = pgTable(
  'tool_calls',
  {
    id: text()
      .primaryKey()
      .$defaultFn(() => newId('toolCall')),
    messageId: text('message_id').notNull(),
    tenantId: text('tenant_id').notNull(),
    tool: text().notNull(),
    /** Redacted before writing (data-protection §6). */
    arguments: jsonb().$type<Record<string, unknown>>(),
    status: text({ enum: TOOL_CALL_STATUSES }).notNull(),
    durationMs: integer('duration_ms'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'tool_calls_message_fk',
      columns: [t.tenantId, t.messageId],
      foreignColumns: [messages.tenantId, messages.id],
    }).onDelete('cascade'),
    index('tool_calls_message_idx').on(t.tenantId, t.messageId),
    // Retention job: 30 days.
    index('tool_calls_created_idx').on(t.tenantId, t.createdAt),
    oneOf('tool_calls_status_check', t.status, TOOL_CALL_STATUSES),
    tenantIsolation(t.tenantId),
  ],
);

const counter = (name: string) => bigint(name, { mode: 'number' }).notNull().default(0);

export const usageDaily = pgTable(
  'usage_daily',
  {
    tenantId: text('tenant_id').notNull(),
    siteId: text('site_id').notNull(),
    date: date().notNull(),
    conversations: counter('conversations'),
    answers: counter('answers'),
    tokensInput: counter('tokens_input'),
    tokensCached: counter('tokens_cached'),
    tokensOutput: counter('tokens_output'),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6, mode: 'number' }).notNull().default(0),
  },
  (t) => [
    primaryKey({ name: 'usage_daily_pk', columns: [t.tenantId, t.siteId, t.date] }),
    siteReference('usage_daily_site_fk', t),
    tenantIsolation(t.tenantId),
    metricsRead,
  ],
);

export const BUDGET_ALERT_LEVELS = [80, 100] as const;

/**
 * Outbox of budget warnings (B-08): one row per tenant, month and level, written once when the
 * month's spend first reaches it. The worker e-mails the shop's owners and sets `sent_at` (B-12).
 */
export const budgetAlerts = pgTable(
  'budget_alerts',
  {
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    /** First day of the month (UTC). */
    month: date().notNull(),
    /** Percent of the budget: 80 (warning) or 100 (answers stopped). */
    level: integer().notNull(),
    spentUsd: numeric('spent_usd', { precision: 12, scale: 6, mode: 'number' }).notNull(),
    budgetUsd: numeric('budget_usd', { precision: 10, scale: 2, mode: 'number' }).notNull(),
    createdAt: createdAt(),
    sentAt: at('sent_at'),
  },
  (t) => [
    primaryKey({ name: 'budget_alerts_pk', columns: [t.tenantId, t.month, t.level] }),
    check('budget_alerts_level_check', sql`${t.level} in (80, 100)`),
    // The worker's e-mail outbox (B-12): list_unsent_budget_alerts() reads IDs and sent_at only.
    index('budget_alerts_unsent_idx').on(t.createdAt).where(sql`${t.sentAt} is null`),
    tenantIsolation(t.tenantId),
    pgPolicy('resolver_read', { for: 'select', to: resolverRole, using: sql`true` }),
    metricsRead,
  ],
);
