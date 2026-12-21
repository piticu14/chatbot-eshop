import {
  and,
  type Database,
  eq,
  isNotNull,
  lt,
  schema,
  TOOL_CALL_RETENTION_DAYS,
} from '@eshop-chat/db';
import type { AuthDatabase, ExpiredCounts } from '@eshop-chat/db/auth';
import type { SearchIndex } from '@eshop-chat/retrieval';
import { log, logError } from './log.ts';

/**
 * The daily deletion job (ADR 0014, data-protection §5). Each tenant's rows are deleted inside its
 * own withTenant() transaction, so RLS still applies; the cross-tenant lists come from functions that
 * return IDs and numbers only. Logs counts, never content.
 */
const { conversations, toolCalls, products, pages, sites, tenants } = schema;
const DAY_MS = 24 * 3600 * 1000;
const DELETIONS_PER_RUN = 50;

export interface RetentionDependencies {
  database: Pick<
    Database,
    'withTenant' | 'listTenantRetention' | 'listDueTenantDeletions' | 'deleteMerchantTenant'
  >;
  /** Without it (no DATABASE_AUTH_URL), accounts are left alone. */
  authDatabase?: Pick<AuthDatabase, 'deleteOrganization' | 'deleteExpired'> | undefined;
  index: Pick<SearchIndex, 'removeSite'>;
  now?: Date;
}

export interface RetentionSummary {
  conversations: number;
  toolCalls: number;
  products: number;
  pages: number;
  shopsDeleted: number;
  accountsDeleted: number;
  expired: ExpiredCounts | null;
  failed: number;
}

export async function runRetention(deps: RetentionDependencies): Promise<RetentionSummary> {
  const { database, authDatabase, index } = deps;
  const now = deps.now ?? new Date();
  const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
  const summary: RetentionSummary = {
    conversations: 0,
    toolCalls: 0,
    products: 0,
    pages: 0,
    shopsDeleted: 0,
    accountsDeleted: 0,
    expired: null,
    failed: 0,
  };

  // Deleted shops first: their rows go with them, so the per-tenant pass skips them.
  for (const tenantId of await database.listDueTenantDeletions(DELETIONS_PER_RUN)) {
    try {
      const accounts = await deleteShop(deps, tenantId);
      summary.shopsDeleted++;
      summary.accountsDeleted += accounts;
    } catch (error) {
      // Kept closed; tried again tomorrow.
      summary.failed++;
      logError(`Deleting shop ${tenantId}`, error);
    }
  }

  const toolCutoff = ago(TOOL_CALL_RETENTION_DAYS);
  for (const { tenantId, retentionDays } of await database.listTenantRetention()) {
    try {
      const n = await database.withTenant(tenantId, async (tx) => ({
        // Messages and their tool calls go with the conversation (ON DELETE CASCADE).
        conversations: (
          await tx
            .delete(conversations)
            .where(lt(conversations.lastMessageAt, ago(retentionDays)))
            .returning({ id: conversations.id })
        ).length,
        toolCalls: (
          await tx
            .delete(toolCalls)
            .where(lt(toolCalls.createdAt, toolCutoff))
            .returning({ id: toolCalls.id })
        ).length,
        // Removed from the catalogue 30 days ago and already out of the search index.
        products: (
          await tx
            .delete(products)
            .where(and(lt(products.deletedAt, toolCutoff), isNotNull(products.indexedAt)))
            .returning({ id: products.id })
        ).length,
        pages: (
          await tx
            .delete(pages)
            .where(and(lt(pages.deletedAt, toolCutoff), isNotNull(pages.indexedAt)))
            .returning({ id: pages.id })
        ).length,
      }));
      summary.conversations += n.conversations;
      summary.toolCalls += n.toolCalls;
      summary.products += n.products;
      summary.pages += n.pages;
    } catch (error) {
      summary.failed++;
      logError(`Retention for ${tenantId}`, error);
    }
  }

  if (authDatabase) {
    try {
      summary.expired = await authDatabase.deleteExpired(now);
    } catch (error) {
      summary.failed++;
      logError('Expired sign-in data', error);
    }
  }
  return summary;
}

/**
 * Search index, then accounts, then the tenant row (which takes every other row with it). In this
 * order a failure leaves the shop closed and listed, so tomorrow's run finishes the job.
 */
async function deleteShop(deps: RetentionDependencies, tenantId: string): Promise<number> {
  const { database, authDatabase, index } = deps;
  const { siteIds, organizationId } = await database.withTenant(tenantId, async (tx) => {
    const [tenant] = await tx
      .select({ organizationId: tenants.organizationId })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    const rows = await tx.select({ id: sites.id }).from(sites);
    return { siteIds: rows.map((r) => r.id), organizationId: tenant?.organizationId ?? null };
  });
  for (const siteId of siteIds) await index.removeSite({ tenantId, siteId });
  let accounts = 0;
  if (organizationId && authDatabase) {
    accounts = (await authDatabase.deleteOrganization(organizationId)).accounts;
  } else if (organizationId) {
    log.warn('No DATABASE_AUTH_URL: the deleted shop’s team stays', { tenantId });
  }
  const deleted = await database.deleteMerchantTenant(tenantId);
  if (!deleted) throw new Error('The shop is no longer due for deletion');
  log.info('shop deleted', { tenantId, sites: siteIds.length, accounts });
  return accounts;
}
