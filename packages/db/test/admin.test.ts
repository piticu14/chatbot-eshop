import { count } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { migrateDatabase, withOwner } from '../src/admin.ts';
import { connectDatabase, schema } from '../src/index.ts';
import { createSecretBox } from '../src/secrets.ts';
import {
  DEMO_ORDER_LOOKUP_URL,
  DEMO_SITE_ID,
  DEMO_SITE_KEY,
  DEMO_SITE_SECRET,
  DEMO_TENANT_ID,
  seedDemo,
} from '../src/seed.ts';
import { APP_URL, AUTH_URL, METRICS_URL, OWNER_URL } from './urls.ts';

describe('migrations and seed', () => {
  it('can be applied again without changes', async () => {
    await expect(
      migrateDatabase(OWNER_URL, { app: APP_URL, metrics: METRICS_URL, auth: AUTH_URL }),
    ).resolves.toBeUndefined();
  });

  it('refuses the owner as the app user', async () => {
    await expect(migrateDatabase(OWNER_URL, { app: OWNER_URL })).rejects.toThrow(
      'must not use the owner',
    );
  });

  it('refuses the app user or the owner as the metrics user (B-11)', async () => {
    await expect(migrateDatabase(OWNER_URL, { app: APP_URL, metrics: APP_URL })).rejects.toThrow(
      'METRICS_DATABASE_URL must not use the same user as DATABASE_URL',
    );
    await expect(migrateDatabase(OWNER_URL, { app: APP_URL, metrics: OWNER_URL })).rejects.toThrow(
      'METRICS_DATABASE_URL must not use the owner',
    );
  });

  it('refuses a shared or owner user for merchant accounts (B-12)', async () => {
    await expect(migrateDatabase(OWNER_URL, { app: APP_URL, auth: APP_URL })).rejects.toThrow(
      'DATABASE_AUTH_URL must not use the same user as DATABASE_URL',
    );
    await expect(
      migrateDatabase(OWNER_URL, { app: APP_URL, metrics: METRICS_URL, auth: METRICS_URL }),
    ).rejects.toThrow('DATABASE_AUTH_URL must not use the same user as METRICS_DATABASE_URL');
    await expect(migrateDatabase(OWNER_URL, { app: APP_URL, auth: OWNER_URL })).rejects.toThrow(
      'DATABASE_AUTH_URL must not use the owner',
    );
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

  it('gives the demo shop its site secret and order lookups only with the secret box', async () => {
    const secrets = createSecretBox(Buffer.alloc(32, 7).toString('base64'));
    const database = await connectDatabase({ url: APP_URL });
    const site = () =>
      database.withTenant(DEMO_TENANT_ID, async (tx) => (await tx.select().from(schema.sites))[0]);
    try {
      await withOwner(OWNER_URL, (db) => seedDemo(db, { secrets }));
      const on = await site();
      expect(on?.capabilities).toContain('orders');
      expect(on?.settings).toMatchObject({ orderLookupUrl: DEMO_ORDER_LOOKUP_URL });
      expect(secrets.decrypt(on?.siteSecretEncrypted ?? '', DEMO_SITE_ID)).toBe(DEMO_SITE_SECRET);
      await withOwner(OWNER_URL, (db) => seedDemo(db));
      const off = await site();
      expect(off?.capabilities).not.toContain('orders');
      expect(off?.siteSecretEncrypted).toBeNull();
      expect(off?.settings).not.toHaveProperty('orderLookupUrl');
    } finally {
      await database.close();
    }
  });
});
