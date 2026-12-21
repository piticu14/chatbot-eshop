import { eq } from 'drizzle-orm';
import pg from 'pg';
import { migrateDatabase, withOwner } from './admin.ts';
import { newId } from './ids.ts';
import { sites, type TENANT_STATUSES, tenants } from './schema.ts';
import { runWithTenant } from './tenant-scope.ts';

/**
 * Test support, imported as `@eshop-chat/db/testing`. Uses the local Postgres (infra/docker-compose.yml)
 * and only ever touches databases whose name starts with `eshop_chat_test`.
 */
const SERVER = '127.0.0.1:15432';
const ownerUrl = (database: string) =>
  `postgres://eshop_owner:local-dev-only@${SERVER}/${database}`;

export interface TestDatabaseUrls {
  owner: string;
  app: string;
  /** The Grafana user (B-11): reads the metrics_* views only. */
  metrics: string;
  /** The merchant-account user (B-12): the `auth` schema only. */
  auth: string;
}

export function testDatabaseUrls(suffix: string): TestDatabaseUrls {
  const name = `eshop_chat_test_${suffix}`;
  return {
    owner: ownerUrl(name),
    app: `postgres://${name}_app:local-test-only@${SERVER}/${name}`,
    metrics: `postgres://${name}_metrics:local-test-only@${SERVER}/${name}`,
    auth: `postgres://${name}_auth:local-test-only@${SERVER}/${name}`,
  };
}

/** Drops and rebuilds the test database from zero, with all migrations. */
export async function createTestDatabase(suffix: string): Promise<void> {
  const name = `eshop_chat_test_${suffix}`;
  const client = new pg.Client({ connectionString: ownerUrl('postgres') });
  try {
    await client.connect();
  } catch (cause) {
    throw new Error(
      'These tests need local services: docker compose -f infra/docker-compose.yml up -d --wait',
      { cause },
    );
  }
  try {
    // Packages test in parallel, and roles are shared by the whole server: one setup at a time.
    await client.query("select pg_advisory_lock(hashtext('eshop_chat_test_setup'))");
    await client.query(`drop database if exists ${name} with (force)`);
    await client.query(`create database ${name}`);
    const urls = testDatabaseUrls(suffix);
    await migrateDatabase(urls.owner, urls);
  } finally {
    await client.end();
  }
}

export interface TestShop {
  tenantId: string;
  siteId: string;
  siteKey: string;
}

export async function createTestShop(
  owner: string,
  options: {
    allowedOrigins: string[];
    status?: (typeof TENANT_STATUSES)[number];
    name?: string;
    settings?: Record<string, unknown>;
    monthlyBudgetUsd?: number;
  },
): Promise<TestShop> {
  const shop = {
    tenantId: newId('tenant'),
    siteId: newId('site'),
    siteKey: `pk_live_${newId('site')}`,
  };
  await withOwner(owner, (db) =>
    runWithTenant(db, shop.tenantId, async (tx) => {
      await tx.insert(tenants).values({
        id: shop.tenantId,
        name: options.name ?? 'Shop',
        status: options.status ?? 'active',
        monthlyBudgetUsd: options.monthlyBudgetUsd ?? null,
      });
      await tx.insert(sites).values({
        id: shop.siteId,
        tenantId: shop.tenantId,
        siteKey: shop.siteKey,
        allowedOrigins: options.allowedOrigins,
        settings: options.settings ?? {},
      });
    }),
  );
  return shop;
}

export async function setTenantStatus(
  owner: string,
  tenantId: string,
  status: (typeof TENANT_STATUSES)[number],
): Promise<void> {
  await withOwner(owner, (db) =>
    // The local owner is a superuser, so RLS does not narrow this update.
    runWithTenant(db, tenantId, (tx) =>
      tx.update(tenants).set({ status }).where(eq(tenants.id, tenantId)),
    ),
  );
}

/** Moves a scheduled shop deletion into the past, as if the grace period were over (ADR 0014). */
export async function endDeletionGrace(owner: string, tenantId: string): Promise<void> {
  await withOwner(owner, (db) =>
    runWithTenant(db, tenantId, (tx) =>
      tx
        .update(tenants)
        .set({ deleteAfter: new Date(Date.now() - 1000) })
        .where(eq(tenants.id, tenantId)),
    ),
  );
}
