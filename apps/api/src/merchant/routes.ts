import { randomBytes } from 'node:crypto';
import { checkSourceInput, SourceInputError } from '@eshop-chat/connectors';
import {
  ConversationListQuerySchema,
  CreateSiteRequestSchema,
  CreateSourceRequestSchema,
  type DataSource,
  type EmbedResponse,
  type MeResponse,
  MerchantOrderLookupRequestSchema,
  type MerchantSiteSettings,
  ReplaceSecretRequestSchema,
  RetentionRequestSchema,
  ShopDeletionRequestSchema,
  type ShopDeletionResponse,
  type SiteDetail,
  SiteSettingsSchema,
  type SiteSummary,
  UpdateSiteRequestSchema,
  type UsageResponse,
} from '@eshop-chat/contracts';
import {
  and,
  asc,
  createApiKey,
  type Database,
  desc,
  eq,
  newId,
  PUSH_CONNECTOR_ID,
  RETENTION_DAYS_MAX,
  type SecretBox,
  schema,
  sql,
  type TenantTx,
} from '@eshop-chat/db';
import type { AuthDatabase } from '@eshop-chat/db/auth';
import { log } from '@eshop-chat/observability';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { ApiError } from '../errors.ts';
import { readBody } from '../read-body.ts';
import { createSiteSecret, setOrderLookup } from '../site-admin.ts';
import type { MerchantAuth } from './auth.ts';
import {
  assertCanEdit,
  type MerchantEnv,
  requireSession,
  requireTenant,
  type ScopedEnv,
  sameOriginWrites,
} from './context.ts';

/** ASSUMPTION (ADR 0013): limits per tenant and site, against runaway crawling and indexing cost. */
export const MAX_SITES_PER_TENANT = 5;
export const MAX_SOURCES_PER_SITE = 10;

export interface MerchantRoutesOptions {
  auth: MerchantAuth;
  authDatabase: AuthDatabase;
  database: Database;
  secrets: SecretBox;
  config: {
    BETTER_AUTH_URL: string;
    WIDGET_SCRIPT_URL: string;
    API_PUBLIC_URL: string;
    DEFAULT_TENANT_MONTHLY_BUDGET_USD: number;
  };
  /** The bot check needs Cloudflare in the shop's CSP (B-08). */
  turnstile: boolean;
}

const { sites, dataSources, tenants, conversations, messages, usageDaily, products, pages } =
  schema;
const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * Merchant API (B-12, ADR 0013) under `/v1/merchant`. Every request needs a dashboard session; the
 * tenant comes from the active organisation and every query runs in withTenant(), so a merchant can
 * reach only their own shop. Changes need an owner or admin and the dashboard's Origin.
 */
export function createMerchantRoutes(options: MerchantRoutesOptions) {
  const { auth, authDatabase, database, secrets, config } = options;
  const app = new Hono<MerchantEnv>();
  app.use(
    '*',
    bodyLimit({
      maxSize: 64 * 1024,
      onError: () => {
        throw new ApiError(413, 'payload_too_large', 'Request is too large');
      },
    }),
    sameOriginWrites(new URL(config.BETTER_AUTH_URL).origin),
    requireSession(auth),
  );

  app.get('/me', async (c) => {
    const user = c.get('user');
    const organizationId = c.get('organizationId');
    const role = organizationId && (await authDatabase.memberRole(organizationId, user.id));
    let organization: MeResponse['organization'] = null;
    if (organizationId && role) {
      const name = (await authDatabase.organizationName(organizationId)) ?? '';
      const tenant =
        (await database.resolveMerchantTenant(organizationId)) ??
        (await database
          .syncMerchantTenant(organizationId, name)
          .then(() => database.resolveMerchantTenant(organizationId)));
      if (tenant) {
        const [row] = await database.withTenant(tenant.tenantId, (tx) =>
          tx
            .select({
              plan: tenants.plan,
              budget: tenants.monthlyBudgetUsd,
              retentionDays: tenants.retentionDays,
              deleteAfter: tenants.deleteAfter,
            })
            .from(tenants)
            .where(eq(tenants.id, tenant.tenantId)),
        );
        organization = {
          id: organizationId,
          name,
          role,
          tenant: {
            plan: row?.plan ?? 'trial',
            status: tenant.tenantStatus,
            monthlyBudgetUsd: row?.budget ?? config.DEFAULT_TENANT_MONTHLY_BUDGET_USD,
            retentionDays: row?.retentionDays ?? RETENTION_DAYS_MAX,
            deleteAfter: iso(row?.deleteAfter ?? null),
          },
        };
      }
    }
    const body: MeResponse = { user, organization };
    return c.json(body);
  });

  /**
   * Deleting the shop (ADR 0014): the owner only, with the shop's name typed. These two routes also
   * work on a closed shop, so the owner can undo within the grace period.
   */
  const ownerOf = async (c: Context<MerchantEnv>) => {
    const organizationId = c.get('organizationId');
    const role =
      organizationId && (await authDatabase.memberRole(organizationId, c.get('user').id));
    if (!organizationId || !role)
      throw new ApiError(409, 'no_organization', 'Create your shop first');
    if (role !== 'owner')
      throw new ApiError(403, 'forbidden', 'Only the owner can delete the shop');
    return organizationId;
  };

  app.post('/deletion', async (c) => {
    const organizationId = await ownerOf(c);
    const { confirmName } = await readBody(c, ShopDeletionRequestSchema);
    const name = await authDatabase.organizationName(organizationId);
    if (!name || confirmName.trim() !== name.trim()) {
      throw new ApiError(400, 'invalid_request', 'Type the shop name exactly to delete it');
    }
    const at = await database.scheduleMerchantDeletion(organizationId);
    if (!at) throw new ApiError(403, 'shop_inactive', 'Only an active shop can be deleted here');
    log.info('shop deletion scheduled', { deleteAfter: at.toISOString() });
    const body: ShopDeletionResponse = { deleteAfter: at.toISOString() };
    return c.json(body);
  });

  app.delete('/deletion', async (c) => {
    const organizationId = await ownerOf(c);
    if (!(await database.cancelMerchantDeletion(organizationId))) {
      throw new ApiError(404, 'not_found', 'No deletion to cancel');
    }
    log.info('shop deletion cancelled');
    return c.body(null, 204);
  });

  const shop = new Hono<ScopedEnv>();
  shop.use('*', requireTenant(database, authDatabase));
  const inTenant = <T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>) =>
    database.withTenant(tenantId, fn);

  /** The site of this tenant, or 404 (RLS hides other tenants' sites). */
  async function loadSite(tx: TenantTx, siteId: string) {
    const [site] = await tx.select().from(sites).where(eq(sites.id, siteId));
    if (!site) throw new ApiError(404, 'not_found', 'Site not found');
    return site;
  }

  const summary = (site: typeof sites.$inferSelect): SiteSummary => ({
    id: site.id,
    siteKey: site.siteKey,
    allowedOrigins: site.allowedOrigins,
    defaultLocale: site.defaultLocale,
    createdAt: site.createdAt.toISOString(),
  });

  const detail = (site: typeof sites.$inferSelect): SiteDetail => {
    // A broken stored value must not lock the merchant out of the page that fixes it.
    const settings = SiteSettingsSchema.catch({ handover: {} }).parse(site.settings);
    const editable: MerchantSiteSettings = {
      handover: settings.handover,
      privacyUrl: settings.privacyUrl ?? null,
      shopUrl: settings.shopUrl ?? null,
      tone: settings.tone ?? 'neutral',
      topics: settings.topics ?? [],
    };
    return {
      ...summary(site),
      settings: editable,
      capabilities: site.capabilities,
      hasSiteSecret: !!site.siteSecretEncrypted,
      orderLookupUrl: settings.orderLookupUrl ?? null,
    };
  };

  shop.get('/sites', async (c) => {
    const { tenantId } = c.get('scope');
    const rows = await inTenant(tenantId, (tx) =>
      tx.select().from(sites).orderBy(asc(sites.createdAt)),
    );
    return c.json({ sites: rows.map(summary) });
  });

  shop.post('/sites', async (c) => {
    const { tenantId } = assertCanEdit(c);
    const input = await readBody(c, CreateSiteRequestSchema);
    const site = await inTenant(tenantId, async (tx) => {
      const existing = await tx.select({ id: sites.id }).from(sites);
      if (existing.length >= MAX_SITES_PER_TENANT) {
        throw new ApiError(
          409,
          'invalid_request',
          `At most ${MAX_SITES_PER_TENANT} sites per shop`,
        );
      }
      const [row] = await tx
        .insert(sites)
        .values({
          tenantId,
          siteKey: `pk_live_${randomBytes(12).toString('base64url')}`,
          allowedOrigins: input.allowedOrigins,
          defaultLocale: input.defaultLocale,
          // A new site answers from its catalogue and pages; orders need the webhook (B-10).
          capabilities: ['products', 'pages'],
          settings: { handover: {}, shopUrl: input.allowedOrigins[0] },
        })
        .returning();
      if (!row) throw new Error('The site was not created');
      return row;
    });
    return c.json(detail(site), 201);
  });

  shop.get('/sites/:siteId', async (c) => {
    const { tenantId } = c.get('scope');
    const site = await inTenant(tenantId, (tx) => loadSite(tx, c.req.param('siteId')));
    return c.json(detail(site));
  });

  shop.patch('/sites/:siteId', async (c) => {
    const { tenantId } = assertCanEdit(c);
    const input = await readBody(c, UpdateSiteRequestSchema);
    const site = await inTenant(tenantId, async (tx) => {
      const current = await loadSite(tx, c.req.param('siteId'));
      const settings: Record<string, unknown> = { ...current.settings };
      for (const [key, value] of Object.entries(input.settings ?? {})) {
        const empty =
          value === null ||
          (key === 'tone' && value === 'neutral') ||
          (Array.isArray(value) && value.length === 0);
        if (empty) delete settings[key];
        else settings[key] = value;
      }
      SiteSettingsSchema.parse(settings);
      const [row] = await tx
        .update(sites)
        .set({
          settings,
          ...(input.allowedOrigins ? { allowedOrigins: input.allowedOrigins } : {}),
          ...(input.defaultLocale ? { defaultLocale: input.defaultLocale } : {}),
        })
        .where(eq(sites.id, current.id))
        .returning();
      if (!row) throw new Error('The site was not updated');
      return row;
    });
    return c.json(detail(site));
  });

  shop.get('/sites/:siteId/embed', async (c) => {
    const { tenantId } = c.get('scope');
    const site = await inTenant(tenantId, (tx) => loadSite(tx, c.req.param('siteId')));
    const script = new URL(config.WIDGET_SCRIPT_URL);
    const api = new URL(config.API_PUBLIC_URL).origin;
    const apiAttribute = api === script.origin ? '' : ` data-api-url="${api}"`;
    const cloudflare = options.turnstile ? ['https://challenges.cloudflare.com'] : [];
    const body: EmbedResponse = {
      scriptTag: `<script src="${script.href}" data-site-key="${site.siteKey}"${apiAttribute} async></script>`,
      csp: {
        scriptSrc: [script.origin, ...cloudflare],
        connectSrc: [api],
        // Product pictures come from the shop's own feed, usually its own address.
        imgSrc: ["'self'"],
        frameSrc: cloudflare,
      },
    };
    return c.json(body);
  });

  shop.post('/sites/:siteId/site-secret', async (c) => {
    const { tenantId } = assertCanEdit(c);
    const { replace } = await readBody(c, ReplaceSecretRequestSchema);
    const secret = await inTenant(tenantId, async (tx) => {
      const site = await loadSite(tx, c.req.param('siteId'));
      return createSiteSecret(tx, site.id, secrets, replace);
    });
    if (!secret) {
      throw new ApiError(409, 'invalid_request', 'This site has a secret already');
    }
    return c.json({ secret }, 201);
  });

  shop.put('/sites/:siteId/order-lookup', async (c) => {
    const { tenantId } = assertCanEdit(c);
    const { url } = await readBody(c, MerchantOrderLookupRequestSchema);
    const site = await inTenant(tenantId, async (tx) => {
      const current = await loadSite(tx, c.req.param('siteId'));
      if (url && !current.siteSecretEncrypted) {
        throw new ApiError(409, 'invalid_request', 'Create the site secret first');
      }
      await setOrderLookup(tx, current.id, url ?? undefined);
      return loadSite(tx, current.id);
    });
    return c.json(detail(site));
  });

  shop.post('/sites/:siteId/api-keys', async (c) => {
    const { tenantId } = assertCanEdit(c);
    const { key } = await inTenant(tenantId, async (tx) => {
      const site = await loadSite(tx, c.req.param('siteId'));
      return createApiKey(tx, { tenantId, siteId: site.id });
    });
    return c.json({ secret: key }, 201);
  });

  /** The address in a source's settings; nothing else, since settings may hold tokens. */
  const sourceUrl = (row: typeof dataSources.$inferSelect): string | null => {
    if (!row.configEncrypted) return null;
    try {
      const config = secrets.decrypt(row.configEncrypted, row.id) as Record<string, unknown>;
      const url = config.url ?? config.siteUrl;
      return typeof url === 'string' ? url : null;
    } catch {
      return null;
    }
  };

  shop.get('/sites/:siteId/sources', async (c) => {
    const { tenantId } = c.get('scope');
    const result = await inTenant(tenantId, async (tx) => {
      const site = await loadSite(tx, c.req.param('siteId'));
      const rows = await tx
        .select()
        .from(dataSources)
        .where(eq(dataSources.siteId, site.id))
        .orderBy(asc(dataSources.createdAt));
      const counts = await tx.execute<{ source_id: string; n: number; waiting: number }>(sql`
        select source_id, count(*)::int as n, count(*) filter (where indexed_at is null)::int as waiting
        from (
          select source_id, indexed_at from ${products}
            where site_id = ${site.id} and deleted_at is null
          union all
          select source_id, indexed_at from ${pages}
            where site_id = ${site.id} and deleted_at is null
        ) items group by source_id`);
      return { rows, counts: counts.rows };
    });
    const items = new Map(result.counts.map((r) => [r.source_id, r.n]));
    const sources: DataSource[] = result.rows.map((row) => ({
      id: row.id,
      connectorId: row.connectorId,
      url: sourceUrl(row),
      schedule: row.schedule,
      nextSyncAt: iso(row.nextSyncAt),
      lastSyncAt: iso(row.lastSyncAt),
      lastStatus: row.lastStatus,
      lastMessage: row.lastMessage,
      items: items.get(row.id) ?? 0,
    }));
    const waitingForIndex = result.counts.reduce((sum, r) => sum + r.waiting, 0);
    return c.json({ sources, waitingForIndex });
  });

  shop.post('/sites/:siteId/sources', async (c) => {
    const { tenantId } = assertCanEdit(c);
    const input = await readBody(c, CreateSourceRequestSchema);
    let source: ReturnType<typeof checkSourceInput>;
    try {
      source = checkSourceInput(input);
    } catch (error) {
      if (error instanceof SourceInputError) {
        throw new ApiError(400, 'invalid_request', error.message);
      }
      throw error;
    }
    const id = newId('dataSource');
    await inTenant(tenantId, async (tx) => {
      const site = await loadSite(tx, c.req.param('siteId'));
      const existing = await tx
        .select({ id: dataSources.id })
        .from(dataSources)
        .where(eq(dataSources.siteId, site.id));
      if (existing.length >= MAX_SOURCES_PER_SITE) {
        throw new ApiError(409, 'invalid_request', `At most ${MAX_SOURCES_PER_SITE} sources`);
      }
      await tx.insert(dataSources).values({
        id,
        tenantId,
        siteId: site.id,
        connectorId: source.connectorId,
        configEncrypted: secrets.encrypt(source.config, id),
        schedule: source.schedule,
        // The worker looks for due syncs every minute.
        nextSyncAt: new Date(),
      });
    });
    return c.json({ id }, 201);
  });

  shop.post('/sites/:siteId/sources/:sourceId/sync', async (c) => {
    const { tenantId } = assertCanEdit(c);
    const updated = await inTenant(tenantId, async (tx) => {
      const site = await loadSite(tx, c.req.param('siteId'));
      return tx
        .update(dataSources)
        .set({ nextSyncAt: new Date() })
        .where(
          and(
            eq(dataSources.id, c.req.param('sourceId')),
            eq(dataSources.siteId, site.id),
            sql`${dataSources.connectorId} <> ${PUSH_CONNECTOR_ID}`,
          ),
        )
        .returning({ id: dataSources.id });
    });
    if (updated.length === 0) throw new ApiError(404, 'not_found', 'Source not found');
    return c.body(null, 202);
  });

  shop.get('/conversations', async (c) => {
    const { tenantId } = c.get('scope');
    const query = ConversationListQuerySchema.safeParse(c.req.query());
    if (!query.success) throw new ApiError(400, 'invalid_request', 'Invalid filter');
    const { siteId, feedback, before, limit } = query.data;
    const cursor = before ? parseCursor(before) : undefined;
    const rows = await inTenant(tenantId, (tx) =>
      tx.execute<SummaryRow>(sql`
        select ${SUMMARY_COLUMNS}
        from ${conversations} c
        where true
          ${siteId ? sql`and c.site_id = ${siteId}` : sql``}
          ${
            cursor
              ? sql`and (date_trunc('milliseconds', c.last_message_at), c.id) < (${cursor.at}::timestamptz, ${cursor.id})`
              : sql``
          }
          ${
            feedback === 'up' || feedback === 'down'
              ? sql`and exists (select from ${messages} m where m.conversation_id = c.id
                       and m.feedback = ${feedback})`
              : feedback === 'any'
                ? sql`and exists (select from ${messages} m where m.conversation_id = c.id
                       and m.feedback is not null)`
                : sql``
          }
        order by date_trunc('milliseconds', c.last_message_at) desc, c.id desc
        limit ${limit + 1}`),
    );
    const page = rows.rows.slice(0, limit).map(toSummary);
    const last = page.at(-1);
    return c.json({
      conversations: page,
      next: rows.rows.length > limit && last ? `${last.lastMessageAt}_${last.id}` : null,
    });
  });

  shop.get('/conversations/:id', async (c) => {
    const { tenantId } = c.get('scope');
    const id = c.req.param('id');
    const result = await inTenant(tenantId, async (tx) => {
      const head = await tx.execute<SummaryRow>(sql`
        select ${SUMMARY_COLUMNS} from ${conversations} c where c.id = ${id}`);
      const list = await tx
        .select({
          id: messages.id,
          role: messages.role,
          content: messages.content,
          status: messages.status,
          feedback: messages.feedback,
          createdAt: messages.createdAt,
        })
        .from(messages)
        .where(eq(messages.conversationId, id))
        .orderBy(asc(messages.createdAt), asc(messages.id));
      return { head: head.rows[0], list };
    });
    if (!result.head) throw new ApiError(404, 'not_found', 'Conversation not found');
    return c.json({
      ...toSummary(result.head),
      messageList: result.list.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })),
    });
  });

  /** A shopper asked the merchant to delete their data (data-protection §7). */
  shop.delete('/conversations/:id', async (c) => {
    const { tenantId } = assertCanEdit(c);
    const id = c.req.param('id');
    const deleted = await inTenant(tenantId, (tx) =>
      tx.delete(conversations).where(eq(conversations.id, id)).returning({ id: conversations.id }),
    );
    if (deleted.length === 0) throw new ApiError(404, 'not_found', 'Conversation not found');
    log.info('conversation deleted by merchant', { conversationId: id });
    return c.body(null, 204);
  });

  shop.put('/retention', async (c) => {
    const { organizationId } = assertCanEdit(c);
    const { days } = await readBody(c, RetentionRequestSchema);
    const saved = await database.setMerchantRetention(organizationId, days);
    if (saved === undefined) throw new ApiError(404, 'not_found', 'Shop not found');
    return c.json({ retentionDays: saved });
  });

  shop.get('/usage', async (c) => {
    const { tenantId } = c.get('scope');
    const siteId = c.req.query('siteId');
    const result = await inTenant(tenantId, async (tx) => {
      const [month] = await tx
        .execute<{ start: string; spent: string | null }>(sql`
          select to_char(date_trunc('month', now() at time zone 'utc'), 'YYYY-MM-DD') as start,
            (select sum(cost_usd) from ${usageDaily}
              where date >= date_trunc('month', now() at time zone 'utc')::date) as spent`)
        .then((r) => r.rows);
      const [tenant] = await tx
        .select({ budget: tenants.monthlyBudgetUsd })
        .from(tenants)
        .where(eq(tenants.id, tenantId));
      const days = await tx
        .select({
          date: usageDaily.date,
          conversations: sql<number>`sum(${usageDaily.conversations})::int`,
          answers: sql<number>`sum(${usageDaily.answers})::int`,
          costUsd: sql<number>`sum(${usageDaily.costUsd})::float8`,
        })
        .from(usageDaily)
        .where(
          and(
            sql`${usageDaily.date} > (now() at time zone 'utc')::date - 31`,
            siteId ? eq(usageDaily.siteId, siteId) : undefined,
          ),
        )
        .groupBy(usageDaily.date)
        .orderBy(desc(usageDaily.date));
      return { month, budget: tenant?.budget, days };
    });
    const body: UsageResponse = {
      month: {
        start: result.month?.start ?? '',
        spentUsd: Number(result.month?.spent ?? 0),
        budgetUsd: result.budget ?? config.DEFAULT_TENANT_MONTHLY_BUDGET_USD,
      },
      days: result.days,
    };
    return c.json(body);
  });

  app.route('/', shop);
  return app;
}

/** `<lastMessageAt>_<conversation ID>` of the last row of the previous page. */
function parseCursor(value: string): { at: string; id: string } {
  const [at, id] = value.split('_conv_');
  if (!at || !id || Number.isNaN(Date.parse(at))) {
    throw new ApiError(400, 'invalid_request', 'Invalid page cursor');
  }
  return { at, id: `conv_${id}` };
}

type SummaryRow = {
  id: string;
  site_id: string;
  locale: string;
  started_at: Date;
  last_message_at: Date;
  first_question: string | null;
  message_count: number;
  feedback_up: number;
  feedback_down: number;
  verified_customer: boolean;
};

const SUMMARY_COLUMNS = sql`
  c.id, c.site_id, c.locale, c.started_at, c.last_message_at,
  (select left(m.content, 200) from ${messages} m
    where m.conversation_id = c.id and m.role = 'user'
    order by m.created_at, m.id limit 1) as first_question,
  (select count(*)::int from ${messages} m where m.conversation_id = c.id) as message_count,
  (select count(*)::int from ${messages} m
    where m.conversation_id = c.id and m.feedback = 'up') as feedback_up,
  (select count(*)::int from ${messages} m
    where m.conversation_id = c.id and m.feedback = 'down') as feedback_down,
  c.customer_ref is not null as verified_customer`;

const toSummary = (r: SummaryRow) => ({
  id: r.id,
  siteId: r.site_id,
  locale: r.locale,
  startedAt: new Date(r.started_at).toISOString(),
  lastMessageAt: new Date(r.last_message_at).toISOString(),
  firstQuestion: r.first_question ?? '',
  messages: r.message_count,
  feedbackUp: r.feedback_up,
  feedbackDown: r.feedback_down,
  verifiedCustomer: r.verified_customer,
});
