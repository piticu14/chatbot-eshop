import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type AuthDatabase, connectAuthDatabase } from '../src/auth-database.ts';
import * as authSchema from '../src/auth-schema.ts';
import { connectDatabase, type Database, newId, schema } from '../src/index.ts';
import { runWithTenant } from '../src/tenant-scope.ts';
import { createTenant } from './fixtures.ts';
import { APP_URL, AUTH_URL, METRICS_URL, OWNER_URL } from './urls.ts';

/** Merchant accounts (B-12, ADR 0013): the auth schema, its user, and the tenant link. */
const owner = new pg.Pool({ connectionString: OWNER_URL });
const ownerDb = drizzle({ client: owner, schema });
const rawAuth = new pg.Pool({ connectionString: AUTH_URL, max: 1 });
const rawApp = new pg.Pool({ connectionString: APP_URL, max: 1 });
let database: Database;
let auth: AuthDatabase;

const PERMISSION_DENIED = { code: '42501' };

beforeAll(async () => {
  database = await connectDatabase({ url: APP_URL, maxConnections: 1 });
  auth = await connectAuthDatabase({ url: AUTH_URL, maxConnections: 1 });
});

afterAll(async () => {
  await auth?.close();
  await database?.close();
  await Promise.all([rawAuth.end(), rawApp.end(), owner.end()]);
});

const tenantRow = async (id: string) =>
  (await ownerDb.select().from(schema.tenants).where(eq(schema.tenants.id, id)))[0];

async function addPerson(org: string, role: string, options: { verified?: boolean } = {}) {
  const id = newId('site').replace('site_', 'usr_');
  const now = new Date();
  await auth.db.insert(authSchema.user).values({
    id,
    name: `Person ${role}`,
    email: `${id.toLowerCase()}@shop.example`,
    emailVerified: options.verified ?? true,
    locale: 'en',
  });
  await auth.db
    .insert(authSchema.member)
    .values({ id: `mem_${id}`, organizationId: org, userId: id, role, createdAt: now });
  return id;
}

async function addOrganization(name = 'Bike shop') {
  const id = `org_${newId('site').slice(5)}`;
  await auth.db
    .insert(authSchema.organization)
    .values({ id, name, slug: id.toLowerCase(), createdAt: new Date() });
  return id;
}

describe('the auth schema', () => {
  it('is used by the auth user, which cannot read any shop data', async () => {
    await expect(rawAuth.query('select count(*) from auth.user')).resolves.toBeTruthy();
    for (const table of ['tenants', 'sites', 'messages', 'budget_alerts']) {
      await expect(rawAuth.query(`select * from public.${table}`)).rejects.toMatchObject(
        PERMISSION_DENIED,
      );
    }
    await expect(
      rawAuth.query(`select sync_merchant_tenant('org', 'ten_x', 'x')`),
    ).rejects.toMatchObject(PERMISSION_DENIED);
    await expect(rawAuth.query(`select * from resolve_site('x')`)).rejects.toMatchObject(
      PERMISSION_DENIED,
    );
  });

  it('is closed to the app and metrics users', async () => {
    await expect(rawApp.query('select * from auth.user')).rejects.toMatchObject(PERMISSION_DENIED);
    await expect(rawApp.query('select * from auth.session')).rejects.toMatchObject(
      PERMISSION_DENIED,
    );
    const metrics = new pg.Client({ connectionString: METRICS_URL });
    await metrics.connect();
    try {
      await expect(metrics.query('select * from auth.account')).rejects.toMatchObject(
        PERMISSION_DENIED,
      );
    } finally {
      await metrics.end();
    }
  });

  it('covers every table the auth user can use, and nothing outside it', async () => {
    const { rows } = await owner.query<{ name: string }>(
      `select c.relname as name from pg_class c
       where c.relnamespace = 'auth'::regnamespace and c.relkind = 'r'
         and has_table_privilege('chat_auth', c.oid, 'select,insert,update,delete')`,
    );
    expect(rows.map((r) => r.name).sort()).toEqual(
      [
        'account',
        'invitation',
        'member',
        'organization',
        'rate_limit',
        'session',
        'user',
        'verification',
      ].sort(),
    );
    const outside = await owner.query(
      `select c.relname from pg_class c
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v')
         and has_table_privilege('chat_auth', c.oid, 'select,insert,update,delete')`,
    );
    expect(outside.rows).toEqual([]);
  });

  it('refuses the wrong user on either connection', async () => {
    await expect(connectAuthDatabase({ url: APP_URL })).rejects.toThrow('DATABASE_AUTH_URL');
    await expect(connectAuthDatabase({ url: OWNER_URL })).rejects.toThrow('DATABASE_AUTH_URL');
    await expect(connectDatabase({ url: AUTH_URL })).rejects.toThrow('restricted app user');
  });
});

describe('merchant tenants', () => {
  it('creates a trial tenant for a new organisation, once', async () => {
    const org = await addOrganization();
    const tenantId = await database.syncMerchantTenant(org, '  Bike shop  ');
    expect(await tenantRow(tenantId)).toMatchObject({
      name: 'Bike shop',
      plan: 'trial',
      monthlyBudgetUsd: 2,
      status: 'active',
      organizationId: org,
    });
    expect(await database.syncMerchantTenant(org, 'Bike shop')).toBe(tenantId);
    expect(await database.resolveMerchantTenant(org)).toEqual({ tenantId, tenantStatus: 'active' });
  });

  it('only renames on later calls: budget, plan and status stay as the operator set them', async () => {
    const org = await addOrganization();
    const tenantId = await database.syncMerchantTenant(org, 'Old name');
    await runWithTenant(ownerDb, tenantId, (tx) =>
      tx
        .update(schema.tenants)
        .set({ monthlyBudgetUsd: 25, plan: 'pilot', status: 'suspended' })
        .where(eq(schema.tenants.id, tenantId)),
    );
    expect(await database.syncMerchantTenant(org, 'New name')).toBe(tenantId);
    expect(await tenantRow(tenantId)).toMatchObject({
      name: 'New name',
      monthlyBudgetUsd: 25,
      plan: 'pilot',
      status: 'suspended',
    });
    expect(await database.resolveMerchantTenant(org)).toEqual({
      tenantId,
      tenantStatus: 'suspended',
    });
  });

  it('refuses bad input and cannot reach tenants without an organisation', async () => {
    const org = await addOrganization();
    await expect(database.syncMerchantTenant(org, '   ')).rejects.toThrow();
    await expect(database.syncMerchantTenant('', 'Shop')).rejects.toThrow();
    await expect(
      rawApp.query(`select sync_merchant_tenant($1, 'ten_not-an-id', 'Shop')`, [org]),
    ).rejects.toThrow('invalid tenant id');
    // A demo or test tenant keeps its name even if someone passes its ID.
    const operatorTenant = await createTenant(ownerDb);
    await expect(
      rawApp.query(`select sync_merchant_tenant($1, $2, 'Taken over')`, [
        await addOrganization(),
        operatorTenant.tenantId,
      ]),
    ).rejects.toMatchObject({ code: '23505' });
    expect(await tenantRow(operatorTenant.tenantId)).toMatchObject({ organizationId: null });
    expect((await tenantRow(operatorTenant.tenantId))?.name).not.toBe('Taken over');
    expect(await database.resolveMerchantTenant('org_unknown')).toBeUndefined();
  });

  it('keeps the app user read-only on tenants outside the function', async () => {
    const org = await addOrganization();
    const tenantId = await database.syncMerchantTenant(org, 'Shop');
    await expect(
      database.withTenant(tenantId, (tx) =>
        tx
          .update(schema.tenants)
          .set({ monthlyBudgetUsd: 1000 })
          .where(eq(schema.tenants.id, tenantId)),
      ),
    ).rejects.toMatchObject({ cause: PERMISSION_DENIED });
  });
});

describe('organisation lookups', () => {
  it('finds roles and the verified owners and admins to e-mail', async () => {
    const org = await addOrganization();
    const ownerId = await addPerson(org, 'owner');
    const adminId = await addPerson(org, 'admin');
    const memberId = await addPerson(org, 'member');
    await addPerson(org, 'admin', { verified: false });
    const other = await addOrganization();

    expect(await auth.memberRole(org, ownerId)).toBe('owner');
    expect(await auth.memberRole(org, adminId)).toBe('admin');
    expect(await auth.memberRole(org, memberId)).toBe('member');
    expect(await auth.memberRole(other, ownerId)).toBeUndefined();
    expect(await auth.organizationName(org)).toBe('Bike shop');
    const contacts = await auth.organizationContacts(org);
    expect(contacts.map((c) => c.name).sort()).toEqual(['Person admin', 'Person owner']);
    expect(contacts[0]).toEqual({
      email: expect.any(String),
      name: expect.any(String),
      locale: 'en',
    });
  });
});

describe('budget warning outbox', () => {
  it('lists unsent warnings only, as IDs', async () => {
    const f = await createTenant(ownerDb);
    const alert = { tenantId: f.tenantId, spentUsd: 8, budgetUsd: 10 };
    await runWithTenant(ownerDb, f.tenantId, (tx) =>
      tx.insert(schema.budgetAlerts).values([
        { ...alert, month: '2026-11-01', level: 80, sentAt: new Date() },
        { ...alert, month: '2026-11-01', level: 100 },
      ]),
    );
    const unsent = await database.listUnsentBudgetAlerts(1000);
    const november = unsent.filter((a) => a.tenantId === f.tenantId && a.month === '2026-11-01');
    expect(november).toEqual([{ tenantId: f.tenantId, month: '2026-11-01', level: 100 }]);
  });
});
