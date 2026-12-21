import { redact } from '@eshop-chat/contracts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { hashApiKey } from './api-keys.ts';
import { newId } from './ids.ts';
import * as schema from './schema.ts';
import { runWithTenant, type TenantTx } from './tenant-scope.ts';

export interface ResolvedSite {
  tenantId: string;
  siteId: string;
  allowedOrigins: string[];
  tenantStatus: (typeof schema.TENANT_STATUSES)[number];
}

export interface ResolvedApiKey {
  tenantId: string;
  siteId: string;
  sourceId: string;
  tenantStatus: ResolvedSite['tenantStatus'];
}

export interface DueSource {
  tenantId: string;
  sourceId: string;
}

export interface UnindexedSite {
  tenantId: string;
  siteId: string;
}

export interface MerchantTenant {
  tenantId: string;
  tenantStatus: ResolvedSite['tenantStatus'];
}

export interface UnsentBudgetAlert {
  tenantId: string;
  /** First day of the month, `YYYY-MM-DD`. */
  month: string;
  level: number;
}

export interface TenantRetention {
  tenantId: string;
  retentionDays: number;
}

export interface Database {
  /** The only way to read or write tenant data. The tenant ID comes from the verified visitor JWT. */
  withTenant<T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T>;
  /** Finds the site for a public site key, before a tenant is known (session creation, B-03). */
  resolveSite(siteKey: string): Promise<ResolvedSite | undefined>;
  /** Finds the site for a secret push key, before a tenant is known. Revoked keys are not found. */
  resolveApiKey(key: string): Promise<ResolvedApiKey | undefined>;
  /** Sources of active tenants whose next sync is due, longest waiting first. IDs only. */
  listDueSources(limit: number): Promise<DueSource[]>;
  /** Sites of active tenants with items waiting for the search index (B-06). IDs only. */
  listUnindexedSites(limit: number): Promise<UnindexedSite[]>;
  /**
   * Creates the tenant of a new merchant organisation with the trial plan and budget, or renames the
   * existing one (B-12). Returns the tenant ID. Cannot touch tenants without an organisation.
   */
  syncMerchantTenant(organizationId: string, name: string): Promise<string>;
  /** The tenant of a merchant organisation (B-12), before a tenant is known. */
  resolveMerchantTenant(organizationId: string): Promise<MerchantTenant | undefined>;
  /** Budget warnings not e-mailed yet, oldest first, across tenants (B-12). IDs only. */
  listUnsentBudgetAlerts(limit: number): Promise<UnsentBudgetAlert[]>;
  /** A merchant's conversation retention, 30 to 180 days (ADR 0014). Undefined: no such tenant. */
  setMerchantRetention(organizationId: string, days: number): Promise<number | undefined>;
  /** Closes the shop now and deletes it after the grace period. Undefined: not an active shop. */
  scheduleMerchantDeletion(organizationId: string): Promise<Date | undefined>;
  /** Undoes a scheduled deletion within the grace period. */
  cancelMerchantDeletion(organizationId: string): Promise<boolean>;
  /** Deletes a closed tenant whose grace period is over; returns its organisation, if it did. */
  deleteMerchantTenant(tenantId: string): Promise<string | undefined>;
  /** Every tenant's conversation retention (the daily job). IDs and numbers only. */
  listTenantRetention(): Promise<TenantRetention[]>;
  /** Deleted shops whose grace period is over. */
  listDueTenantDeletions(limit: number): Promise<string[]>;
  close(): Promise<void>;
}

/**
 * Connects as the restricted app user. The plain Drizzle handle is not exposed, and startup fails if
 * the user could bypass row-level security (superuser, BYPASSRLS or table owner).
 */
export async function connectDatabase(options: {
  url: string;
  maxConnections?: number;
}): Promise<Database> {
  const pool = new pg.Pool({ connectionString: options.url, max: options.maxConnections ?? 10 });
  // Without a listener, a dropped idle connection would crash the process. The pool replaces it.
  pool.on('error', (error) =>
    console.error('Idle database connection failed:', redact(error.message)),
  );
  try {
    await assertRestrictedUser(pool);
  } catch (error) {
    await pool.end();
    throw error;
  }
  const db = drizzle({ client: pool, schema });

  return {
    withTenant: (tenantId, fn) => runWithTenant(db, tenantId, fn),
    async resolveSite(siteKey) {
      const result = await db.execute<{
        tenant_id: string;
        site_id: string;
        allowed_origins: string[];
        tenant_status: ResolvedSite['tenantStatus'];
      }>(sql`select * from resolve_site(${siteKey})`);
      const row = result.rows[0];
      return (
        row && {
          tenantId: row.tenant_id,
          siteId: row.site_id,
          allowedOrigins: row.allowed_origins,
          tenantStatus: row.tenant_status,
        }
      );
    },
    async resolveApiKey(key) {
      const result = await db.execute<{
        tenant_id: string;
        site_id: string;
        source_id: string;
        tenant_status: ResolvedSite['tenantStatus'];
      }>(sql`select * from resolve_api_key(${hashApiKey(key)})`);
      const row = result.rows[0];
      return (
        row && {
          tenantId: row.tenant_id,
          siteId: row.site_id,
          sourceId: row.source_id,
          tenantStatus: row.tenant_status,
        }
      );
    },
    async listDueSources(limit) {
      const result = await db.execute<{ tenant_id: string; source_id: string }>(
        sql`select * from list_due_sources(${limit})`,
      );
      return result.rows.map((r) => ({ tenantId: r.tenant_id, sourceId: r.source_id }));
    },
    async listUnindexedSites(limit) {
      const result = await db.execute<{ tenant_id: string; site_id: string }>(
        sql`select * from list_unindexed_sites(${limit})`,
      );
      return result.rows.map((r) => ({ tenantId: r.tenant_id, siteId: r.site_id }));
    },
    async syncMerchantTenant(organizationId, name) {
      const result = await db.execute<{ id: string }>(
        sql`select sync_merchant_tenant(${organizationId}, ${newId('tenant')}, ${name}) as id`,
      );
      const id = result.rows[0]?.id;
      if (!id) throw new Error('The tenant was not created');
      return id;
    },
    async resolveMerchantTenant(organizationId) {
      const result = await db.execute<{ tenant_id: string; tenant_status: string }>(
        sql`select * from resolve_merchant_tenant(${organizationId})`,
      );
      const row = result.rows[0];
      return (
        row && {
          tenantId: row.tenant_id,
          tenantStatus: row.tenant_status as MerchantTenant['tenantStatus'],
        }
      );
    },
    async listUnsentBudgetAlerts(limit) {
      const result = await db.execute<{ tenant_id: string; month: string; level: number }>(
        sql`select tenant_id, to_char(month, 'YYYY-MM-DD') as month, level
            from list_unsent_budget_alerts(${limit})`,
      );
      return result.rows.map((r) => ({ tenantId: r.tenant_id, month: r.month, level: r.level }));
    },
    async setMerchantRetention(organizationId, days) {
      const result = await db.execute<{ days: number | null }>(
        sql`select set_merchant_retention(${organizationId}, ${days}) as days`,
      );
      return result.rows[0]?.days ?? undefined;
    },
    async scheduleMerchantDeletion(organizationId) {
      const result = await db.execute<{ at: string | Date | null }>(
        sql`select schedule_merchant_deletion(${organizationId}) as at`,
      );
      const at = result.rows[0]?.at;
      return at ? new Date(at) : undefined;
    },
    async cancelMerchantDeletion(organizationId) {
      const result = await db.execute<{ ok: boolean }>(
        sql`select cancel_merchant_deletion(${organizationId}) as ok`,
      );
      return result.rows[0]?.ok === true;
    },
    async deleteMerchantTenant(tenantId) {
      const result = await db.execute<{ org: string | null }>(
        sql`select delete_merchant_tenant(${tenantId}) as org`,
      );
      return result.rows[0]?.org ?? undefined;
    },
    async listTenantRetention() {
      const result = await db.execute<{ tenant_id: string; retention_days: number }>(
        sql`select tenant_id, retention_days from list_tenant_retention()`,
      );
      return result.rows.map((r) => ({ tenantId: r.tenant_id, retentionDays: r.retention_days }));
    },
    async listDueTenantDeletions(limit) {
      const result = await db.execute<{ tenant_id: string }>(
        sql`select tenant_id from list_due_tenant_deletions(${limit})`,
      );
      return result.rows.map((r) => r.tenant_id);
    },
    close: () => pool.end(),
  };
}

async function assertRestrictedUser(pool: pg.Pool): Promise<void> {
  // pg_has_role also finds privileges reachable through SET ROLE. It is true for every role if the
  // user is a superuser.
  const { rows } = await pool.query<{ unsafe: boolean }>(`
    select exists (
      select from pg_roles r
      where pg_has_role(current_user, r.oid, 'member')
        and (r.rolsuper or r.rolbypassrls
          -- Merchant accounts (B-12) have their own user; the app must not read them.
          or r.rolname = 'chat_auth'
          or exists (select from pg_class c
                     where c.relowner = r.oid and c.relnamespace = 'public'::regnamespace))
    ) as unsafe`);
  if (rows[0]?.unsafe !== false) {
    throw new Error('DATABASE_URL must use the restricted app user, not an owner or superuser');
  }
}
