import { count, eq, getTableName, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectDatabase, type Database, newId, schema } from '../src/index.ts';
import { runWithTenant } from '../src/tenant-scope.ts';
import { createTenant, METRICS_VIEWS, rowsFor, type TenantFixture } from './fixtures.ts';
import { APP_URL, OWNER_URL } from './urls.ts';

/** Every table except `tenants`, which the app can only read (tested separately). */
const TABLES = [
  schema.sites,
  schema.dataSources,
  schema.apiKeys,
  schema.products,
  schema.pages,
  schema.conversations,
  schema.messages,
  schema.toolCalls,
  schema.usageDaily,
  schema.budgetAlerts,
] as const;
type Rows = ReturnType<typeof rowsFor>;
const named = TABLES.map((table) => ({ name: getTableName(table) as keyof Rows, table }));

const RLS_VIOLATION = '42501';
const FK_VIOLATION = '23503';
const pgError = (code: string) =>
  expect.objectContaining({ cause: expect.objectContaining({ code }) });

const owner = new pg.Pool({ connectionString: OWNER_URL });
const ownerDb = drizzle({ client: owner, schema });
/** A single raw connection as the app user: shows what happens without withTenant(). */
const rawApp = new pg.Pool({ connectionString: APP_URL, max: 1 });
let database: Database;
let a: TenantFixture;
let b: TenantFixture;

beforeAll(async () => {
  a = await createTenant(ownerDb);
  b = await createTenant(ownerDb);
  // One connection, so every test reuses the one another tenant just used.
  database = await connectDatabase({ url: APP_URL, maxConnections: 1 });
});

afterAll(async () => {
  await database?.close();
  await rawApp.end();
  await owner.end();
});

describe('schema rules', () => {
  it('covers every table in the database', async () => {
    const { rows } = await owner.query<{ name: string }>(
      `select relname as name from pg_class
       where relnamespace = 'public'::regnamespace and relkind in ('r', 'p', 'v', 'm', 'f')`,
    );
    // The metrics_* views are tested in metrics.test.ts.
    const tested = ['tenants', ...named.map((t) => t.name), ...METRICS_VIEWS];
    expect(rows.map((r) => r.name).sort()).toEqual(tested.sort());
  });

  it('enables and forces RLS with exactly the expected policies', async () => {
    const { rows } = await owner.query(
      `select c.relname, c.relrowsecurity, c.relforcerowsecurity,
         (select array_agg(p.polname::text order by p.polname) from pg_policy p
          where p.polrelid = c.oid) as policies
       from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'`,
    );
    for (const row of rows) {
      const resolvable = [
        'sites',
        'tenants',
        'data_sources',
        'api_keys',
        'products',
        'pages',
        // The worker's budget e-mails (B-12).
        'budget_alerts',
      ].includes(row.relname);
      // The metrics views' owner reads number columns of these (B-11, metrics.test.ts).
      const measured = ['tenants', 'messages', 'usage_daily', 'budget_alerts'].includes(
        row.relname,
      );
      expect(row).toMatchObject({
        relrowsecurity: true,
        relforcerowsecurity: true,
        policies: [
          ...(measured ? ['metrics_read'] : []),
          ...(resolvable ? ['resolver_read'] : []),
          'tenant_isolation',
          // sync_merchant_tenant() (B-12, merchant.test.ts).
          ...(row.relname === 'tenants' ? ['tenant_writer'] : []),
        ],
      });
    }
  });

  it('includes tenant_id in every foreign key', async () => {
    const { rows } = await owner.query(
      // Merchant accounts (schema auth, B-12) are not tenant data.
      `select conname from pg_constraint k where contype = 'f'
         and connamespace = 'public'::regnamespace and not exists (
         select from pg_attribute where attrelid = k.conrelid and attnum = any(k.conkey)
           and attname = 'tenant_id')`,
    );
    expect(rows).toEqual([]);
  });
});

describe.each(named)('$name', ({ name, table }) => {
  const ownedBy = (tenantId: string) => eq(table.tenantId, tenantId);
  const countB = async () => {
    const [row] = await ownerDb.select({ n: count() }).from(table).where(ownedBy(b.tenantId));
    return row?.n;
  };

  it('shows only the tenant its own rows', async () => {
    const rows = await database.withTenant(a.tenantId, (tx) =>
      tx.select({ tenantId: table.tenantId }).from(table),
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => r.tenantId))).toEqual(new Set([a.tenantId]));
  });

  it("finds nothing when asking for another tenant's rows", async () => {
    const rows = await database.withTenant(a.tenantId, (tx) =>
      tx.select({ tenantId: table.tenantId }).from(table).where(ownedBy(b.tenantId)),
    );
    expect(rows).toEqual([]);
  });

  it('rejects inserting a row owned by another tenant', async () => {
    await expect(
      database.withTenant(a.tenantId, (tx) => tx.insert(table).values(rowsFor(b)[name] as never)),
    ).rejects.toEqual(pgError(RLS_VIOLATION));
  });

  it("cannot update another tenant's rows", async () => {
    const result = await database.withTenant(a.tenantId, (tx) =>
      tx
        .update(table)
        .set({ tenantId: b.tenantId } as never)
        .where(ownedBy(b.tenantId)),
    );
    expect(result.rowCount).toBe(0);
  });

  it('cannot give its own rows to another tenant', async () => {
    await expect(
      database.withTenant(a.tenantId, (tx) =>
        tx.update(table).set({ tenantId: b.tenantId } as never),
      ),
    ).rejects.toEqual(pgError(RLS_VIOLATION));
  });

  it("cannot delete another tenant's rows", async () => {
    const before = await countB();
    expect(before).toBeGreaterThan(0);
    const result = await database.withTenant(a.tenantId, (tx) =>
      tx.delete(table).where(ownedBy(b.tenantId)),
    );
    expect(result.rowCount).toBe(0);
    expect(await countB()).toBe(before);
  });

  it('returns nothing without withTenant', async () => {
    await rawApp.query('discard all');
    expect((await rawApp.query(`select * from ${name}`)).rows).toEqual([]);
  });

  it('rejects writes without withTenant', async () => {
    const insert = drizzle({ client: rawApp })
      .insert(table)
      .values(rowsFor(a)[name] as never);
    await expect(insert).rejects.toEqual(pgError(RLS_VIOLATION));
  });
});

describe('references', () => {
  // Owned by A, so RLS accepts the row; only the composite key stops the link to B's parent.
  // Tables whose only parent is the tenant itself have no other parent to point to.
  it.each(named.filter((t) => !['sites', 'budget_alerts'].includes(t.name)))(
    "$name cannot point to another tenant's parent",
    async ({ name, table }) => {
      await expect(
        database.withTenant(a.tenantId, (tx) =>
          tx.insert(table).values(rowsFor(b, a.tenantId)[name] as never),
        ),
      ).rejects.toEqual(pgError(FK_VIOLATION));
    },
  );
});

describe('tenants', () => {
  it('shows a tenant only itself', async () => {
    const rows = await database.withTenant(a.tenantId, (tx) =>
      tx.select({ id: schema.tenants.id }).from(schema.tenants),
    );
    expect(rows).toEqual([{ id: a.tenantId }]);
  });

  it('is read-only for the app, even for its own row', async () => {
    const attempts = [
      sql`update tenants set monthly_budget_usd = 9999`,
      sql`delete from tenants`,
      sql`insert into tenants (id, name) values (${a.tenantId}, 'x')`,
    ];
    for (const attempt of attempts) {
      await expect(database.withTenant(a.tenantId, (tx) => tx.execute(attempt))).rejects.toEqual(
        pgError(RLS_VIOLATION),
      );
    }
  });
});

describe('withTenant', () => {
  it('leaves no tenant behind on the pooled connection', async () => {
    // runWithTenant on the raw single-connection pool, so the next query reuses its connection.
    const db = drizzle({ client: rawApp, schema });
    const inside = await runWithTenant(db, a.tenantId, (tx) => tx.select().from(schema.products));
    expect(inside).toHaveLength(1);
    expect((await rawApp.query('select * from products')).rows).toEqual([]);

    const failing = runWithTenant(db, a.tenantId, () => Promise.reject(new Error('boom')));
    await expect(failing).rejects.toThrow('boom');
    expect((await rawApp.query('select * from products')).rows).toEqual([]);
  });

  it('rolls back when the callback fails', async () => {
    await expect(
      database.withTenant(a.tenantId, async (tx) => {
        await tx.delete(schema.products);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const rows = await database.withTenant(b.tenantId, (tx) => tx.select().from(schema.products));
    expect(rows.map((r) => r.tenantId)).toEqual([b.tenantId]);
    const kept = await database.withTenant(a.tenantId, (tx) => tx.select().from(schema.products));
    expect(kept).toHaveLength(1);
  });

  it('keeps parallel tenants apart', async () => {
    const parallel = await connectDatabase({ url: APP_URL, maxConnections: 4 });
    try {
      const wanted = Array.from({ length: 40 }, (_, i) => (i % 2 ? a : b).tenantId);
      const seen = await Promise.all(
        wanted.map((id) =>
          parallel.withTenant(id, async (tx) => {
            await tx.execute(sql`select pg_sleep(0.005)`);
            const rows = await tx.select().from(schema.products);
            return rows.map((r) => r.tenantId);
          }),
        ),
      );
      expect(seen).toEqual(wanted.map((id) => [id]));
    } finally {
      await parallel.close();
    }
  });

  it.each(['', '%', 'ten_', "ten_' or true --", newId('site')])(
    'rejects %j as tenant',
    async (id) => {
      await expect(database.withTenant(id, async () => 1)).rejects.toThrow('Invalid tenant ID');
    },
  );

  it('round-trips values without losing precision', async () => {
    const [row] = await database.withTenant(a.tenantId, (tx) => tx.select().from(schema.products));
    expect(row).toMatchObject({ priceAmount: 2290.5, availability: 'in_stock', deletedAt: null });
  });
});

describe('resolveSite', () => {
  it('finds a site by its exact key, with only what the origin check needs', async () => {
    expect(await database.resolveSite(b.siteKey)).toEqual({
      tenantId: b.tenantId,
      siteId: b.siteId,
      allowedOrigins: ['https://shop.example'],
      tenantStatus: 'active',
    });
  });

  it.each(['', '%', 'pk_live_%', 'unknown'])('finds nothing for %j', async (key) => {
    expect(await database.resolveSite(key)).toBeUndefined();
  });

  it('runs as a role that cannot read the site secret or be used by the app', async () => {
    const { rows } = await owner.query(
      `select pg_get_userbyid(proowner) as owner,
         has_column_privilege('chat_resolver', 'sites', 'site_secret_encrypted', 'select') as secret,
         has_function_privilege('public', oid, 'execute') as open,
         pg_has_role('eshop_chat_test_db_app', 'chat_resolver', 'member') as member
       from pg_proc where proname = 'resolve_site'`,
    );
    expect(rows).toEqual([{ owner: 'chat_resolver', secret: false, open: false, member: false }]);
  });

  it('lets the index lookup read only IDs and indexed_at of catalogue items', async () => {
    const { rows } = await owner.query(
      `select t.table_name, array_agg(c.column_name::text order by c.column_name) as readable
       from information_schema.columns t
       join lateral (select t.column_name) c on
         has_column_privilege('chat_resolver', t.table_name, t.column_name, 'select')
       where t.table_schema = 'public' and t.table_name in ('products', 'pages')
       group by t.table_name order by t.table_name`,
    );
    expect(rows).toEqual([
      { table_name: 'pages', readable: ['indexed_at', 'site_id', 'tenant_id'] },
      { table_name: 'products', readable: ['indexed_at', 'site_id', 'tenant_id'] },
    ]);
    const fn = await owner.query(
      `select pg_get_userbyid(proowner) as owner, has_function_privilege('public', oid, 'execute') as open
       from pg_proc where proname = 'list_unindexed_sites'`,
    );
    expect(fn.rows).toEqual([{ owner: 'chat_resolver', open: false }]);
  });
});

describe('connectDatabase', () => {
  it('refuses a user that bypasses RLS', async () => {
    await expect(connectDatabase({ url: OWNER_URL })).rejects.toThrow('restricted app user');
  });
});
