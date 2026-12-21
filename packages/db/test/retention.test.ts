import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type AuthDatabase, connectAuthDatabase } from '../src/auth-database.ts';
import * as authSchema from '../src/auth-schema.ts';
import {
  connectDatabase,
  type Database,
  newId,
  SHOP_DELETION_GRACE_DAYS,
  schema,
} from '../src/index.ts';
import { createTenant } from './fixtures.ts';
import { APP_URL, AUTH_URL, OWNER_URL } from './urls.ts';

/** Retention and shop deletion (ADR 0014): the narrow functions and the auth cleanup. */
const owner = new pg.Pool({ connectionString: OWNER_URL });
const ownerDb = drizzle({ client: owner, schema });
const rawAuth = new pg.Pool({ connectionString: AUTH_URL, max: 1 });
let database: Database;
let auth: AuthDatabase;
const DAY = 24 * 3600 * 1000;

beforeAll(async () => {
  database = await connectDatabase({ url: APP_URL, maxConnections: 1 });
  auth = await connectAuthDatabase({ url: AUTH_URL, maxConnections: 1 });
});

afterAll(async () => {
  await auth?.close();
  await database?.close();
  await Promise.all([rawAuth.end(), owner.end()]);
});

const tenantRow = async (id: string) =>
  (await ownerDb.select().from(schema.tenants).where(eq(schema.tenants.id, id)))[0];

/** A tenant with a row in every table, owned by a merchant organisation. */
async function merchantTenant() {
  const f = await createTenant(ownerDb);
  const org = `org_${newId('site').slice(5)}`;
  await ownerDb
    .update(schema.tenants)
    .set({ organizationId: org })
    .where(eq(schema.tenants.id, f.tenantId));
  return { ...f, org };
}

const TENANT_TABLES = [
  'sites',
  'data_sources',
  'api_keys',
  'products',
  'pages',
  'conversations',
  'messages',
  'tool_calls',
  'usage_daily',
  'budget_alerts',
];

async function rowsLeft(tenantId: string) {
  const counts: Record<string, number> = {};
  for (const table of TENANT_TABLES) {
    const { rows } = await owner.query<{ n: number }>(
      `select count(*)::int as n from ${table} where tenant_id = $1`,
      [tenantId],
    );
    counts[table] = rows[0]?.n ?? -1;
  }
  return counts;
}

describe('conversation retention', () => {
  it('lets a merchant choose 30 to 180 days, and never touches operator tenants', async () => {
    const shop = await merchantTenant();
    expect((await tenantRow(shop.tenantId))?.retentionDays).toBe(180);
    expect(await database.setMerchantRetention(shop.org, 30)).toBe(30);
    expect((await tenantRow(shop.tenantId))?.retentionDays).toBe(30);
    await expect(database.setMerchantRetention(shop.org, 29)).rejects.toThrow();
    await expect(database.setMerchantRetention(shop.org, 181)).rejects.toThrow();

    const operator = await createTenant(ownerDb);
    expect(await database.setMerchantRetention('org_unknown', 60)).toBeUndefined();
    expect((await tenantRow(operator.tenantId))?.retentionDays).toBe(180);
    const all = await database.listTenantRetention();
    expect(all).toContainEqual({ tenantId: shop.tenantId, retentionDays: 30 });
    expect(all).toContainEqual({ tenantId: operator.tenantId, retentionDays: 180 });
  });
});

describe('shop deletion', () => {
  it('closes the shop at once and can be undone within the grace period', async () => {
    const shop = await merchantTenant();
    const at = await database.scheduleMerchantDeletion(shop.org);
    const expected = Date.now() + SHOP_DELETION_GRACE_DAYS * DAY;
    expect(Math.abs((at?.getTime() ?? 0) - expected)).toBeLessThan(60_000);
    expect(await tenantRow(shop.tenantId)).toMatchObject({ status: 'closed' });
    expect(await database.resolveSite(shop.siteKey)).toMatchObject({ tenantStatus: 'closed' });
    // Twice does not move the date.
    expect(await database.scheduleMerchantDeletion(shop.org)).toBeUndefined();

    expect(await database.cancelMerchantDeletion(shop.org)).toBe(true);
    expect(await tenantRow(shop.tenantId)).toMatchObject({ status: 'active', deleteAfter: null });
    expect(await database.cancelMerchantDeletion(shop.org)).toBe(false);
  });

  it('never reopens a shop the operator suspended or closed', async () => {
    const shop = await merchantTenant();
    await ownerDb
      .update(schema.tenants)
      .set({ status: 'suspended' })
      .where(eq(schema.tenants.id, shop.tenantId));
    expect(await database.scheduleMerchantDeletion(shop.org)).toBeUndefined();
    await ownerDb
      .update(schema.tenants)
      .set({ status: 'closed' })
      .where(eq(schema.tenants.id, shop.tenantId));
    expect(await database.cancelMerchantDeletion(shop.org)).toBe(false);
    expect(await tenantRow(shop.tenantId)).toMatchObject({ status: 'closed' });
  });

  it('deletes every row of the tenant after the grace period, and nothing before', async () => {
    const shop = await merchantTenant();
    const other = await merchantTenant();
    await database.scheduleMerchantDeletion(shop.org);
    expect(await database.deleteMerchantTenant(shop.tenantId)).toBeUndefined();
    expect(await database.listDueTenantDeletions(100)).not.toContain(shop.tenantId);

    await ownerDb
      .update(schema.tenants)
      .set({ deleteAfter: new Date(Date.now() - 1000) })
      .where(eq(schema.tenants.id, shop.tenantId));
    // Past the date, the merchant can no longer undo it: the worker is about to delete.
    expect(await database.cancelMerchantDeletion(shop.org)).toBe(false);
    expect(await database.listDueTenantDeletions(100)).toContain(shop.tenantId);
    expect(Object.values(await rowsLeft(shop.tenantId)).every((n) => n > 0)).toBe(true);

    expect(await database.deleteMerchantTenant(shop.tenantId)).toBe(shop.org);
    expect(await tenantRow(shop.tenantId)).toBeUndefined();
    expect(Object.values(await rowsLeft(shop.tenantId)).every((n) => n === 0)).toBe(true);
    expect(Object.values(await rowsLeft(other.tenantId)).every((n) => n > 0)).toBe(true);
  });

  it('never deletes an operator tenant, even a closed one past its date', async () => {
    const operator = await createTenant(ownerDb);
    await ownerDb
      .update(schema.tenants)
      .set({ status: 'closed', deleteAfter: new Date(Date.now() - DAY) })
      .where(eq(schema.tenants.id, operator.tenantId));
    expect(await database.listDueTenantDeletions(100)).not.toContain(operator.tenantId);
    expect(await database.deleteMerchantTenant(operator.tenantId)).toBeUndefined();
    expect(await tenantRow(operator.tenantId)).toBeDefined();
  });

  it('keeps the functions away from the auth user', async () => {
    for (const call of [
      `select set_merchant_retention('org', 30)`,
      `select schedule_merchant_deletion('org')`,
      `select delete_merchant_tenant('ten_x')`,
      `select * from list_due_tenant_deletions(1)`,
    ]) {
      await expect(rawAuth.query(call)).rejects.toMatchObject({ code: '42501' });
    }
  });
});

describe('merchant accounts', () => {
  async function person(org: string | null, role = 'owner') {
    const id = `usr_${newId('site').slice(5)}`;
    await auth.db.insert(authSchema.user).values({
      id,
      name: 'Person',
      email: `${id.toLowerCase()}@shop.example`,
      emailVerified: true,
      locale: 'cs',
    });
    if (org) {
      await auth.db.insert(authSchema.member).values({
        id: `mem_${id}_${org}`,
        organizationId: org,
        userId: id,
        role,
        createdAt: new Date(),
      });
    }
    return id;
  }
  async function organization() {
    const id = `org_${newId('site').slice(5)}`;
    await auth.db
      .insert(authSchema.organization)
      .values({ id, name: 'Shop', slug: id.toLowerCase(), createdAt: new Date() });
    return id;
  }
  const userExists = async (id: string) =>
    (await auth.db.select().from(authSchema.user).where(eq(authSchema.user.id, id))).length === 1;

  it('deletes the team, and each account that belongs to no other shop', async () => {
    const org = await organization();
    const other = await organization();
    const onlyHere = await person(org);
    const alsoElsewhere = await person(org, 'admin');
    await auth.db.insert(authSchema.member).values({
      id: `mem_x_${alsoElsewhere}`,
      organizationId: other,
      userId: alsoElsewhere,
      role: 'member',
      createdAt: new Date(),
    });
    await auth.db.insert(authSchema.session).values({
      id: newId('site'),
      token: newId('site'),
      userId: alsoElsewhere,
      updatedAt: new Date(),
      expiresAt: new Date(Date.now() + DAY),
      activeOrganizationId: org,
    });
    const bystander = await person(null);

    expect(await auth.deleteOrganization(org)).toEqual({ accounts: 1 });
    expect(await userExists(onlyHere)).toBe(false);
    expect(await userExists(alsoElsewhere)).toBe(true);
    expect(await userExists(bystander)).toBe(true);
    expect(await auth.memberRole(other, alsoElsewhere)).toBe('member');
    expect(await auth.organizationName(org)).toBeUndefined();
    const [session] = await auth.db
      .select()
      .from(authSchema.session)
      .where(eq(authSchema.session.userId, alsoElsewhere));
    expect(session?.activeOrganizationId).toBeNull();
  });

  it('deletes expired sessions, links, invitations and day-old rate-limit counters', async () => {
    const org = await organization();
    const who = await person(org);
    const past = new Date(Date.now() - 1000);
    const future = new Date(Date.now() + DAY);
    const ids = { old: newId('site'), live: newId('site') };
    for (const [id, expiresAt] of [
      [ids.old, past],
      [ids.live, future],
    ] as const) {
      await auth.db
        .insert(authSchema.session)
        .values({ id, token: id, userId: who, expiresAt, updatedAt: new Date() });
      await auth.db
        .insert(authSchema.verification)
        .values({ id, identifier: 'x', value: 'y', expiresAt });
      await auth.db.insert(authSchema.invitation).values({
        id,
        organizationId: org,
        email: 'a@b.example',
        role: 'member',
        status: 'pending',
        expiresAt,
        inviterId: who,
      });
      await auth.db.insert(authSchema.rateLimit).values({
        id,
        key: id,
        count: 1,
        lastRequest: expiresAt === past ? Date.now() - 2 * DAY : Date.now(),
      });
    }
    const counts = await auth.deleteExpired();
    for (const n of Object.values(counts)) expect(n).toBeGreaterThanOrEqual(1);
    const left = async (table: string) =>
      (
        await rawAuth.query(`select id from auth.${table} where id = any($1)`, [
          [ids.old, ids.live],
        ])
      ).rows.map((r) => r.id);
    for (const table of ['session', 'verification', 'invitation', 'rate_limit']) {
      expect(await left(table)).toEqual([ids.live]);
    }
  });
});
