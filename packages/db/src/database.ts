import { redact } from '@eshop-chat/contracts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { hashApiKey } from './api-keys.ts';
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
          or exists (select from pg_class c
                     where c.relowner = r.oid and c.relnamespace = 'public'::regnamespace))
    ) as unsafe`);
  if (rows[0]?.unsafe !== false) {
    throw new Error('DATABASE_URL must use the restricted app user, not an owner or superuser');
  }
}
