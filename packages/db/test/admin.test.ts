import { count } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { migrateDatabase, withOwner } from '../src/admin.ts';
import { connectDatabase, schema } from '../src/index.ts';
import { DEMO_SITE_ID, DEMO_SITE_KEY, DEMO_TENANT_ID, seedDemo } from '../src/seed.ts';
import { APP_URL, OWNER_URL } from './urls.ts';

describe('migrations and seed', () => {
  it('can be applied again without changes', async () => {
    await expect(migrateDatabase(OWNER_URL, APP_URL)).resolves.toBeUndefined();
  });

  it('refuses the owner as the app user', async () => {
    await expect(migrateDatabase(OWNER_URL, OWNER_URL)).rejects.toThrow('must not use the owner');
  });

  it('seeds the demo shop twice without duplicates', async () => {
    await withOwner(OWNER_URL, async (db) => {
      await seedDemo(db);
      await seedDemo(db);
    });
    const database = await connectDatabase({ url: APP_URL });
    try {
      const sites = await database.withTenant(DEMO_TENANT_ID, (tx) =>
        tx.select({ n: count() }).from(schema.sites),
      );
      expect(sites).toEqual([{ n: 1 }]);
      expect(await database.resolveSite(DEMO_SITE_KEY)).toMatchObject({
        tenantId: DEMO_TENANT_ID,
        siteId: DEMO_SITE_ID,
      });
    } finally {
      await database.close();
    }
  });
});
