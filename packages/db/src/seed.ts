import { sites, tenants } from './schema.ts';
import { type Db, runWithTenant } from './tenant-scope.ts';

/** Fixed IDs, so local tokens and URLs survive a re-seed. The site key is public by design. */
export const DEMO_TENANT_ID = 'ten_01KCGJ0000DEM0TENANT000000';
export const DEMO_SITE_ID = 'site_01KCGJ0000DEM0S1TE00000000';
export const DEMO_SITE_KEY = 'pk_live_demo_local';

/** Creates or refreshes the demo shop (the fixture shop in evals/fixtures/demo-shop). */
export async function seedDemo(db: Db): Promise<void> {
  const tenant = { name: 'Horská výbava Demo', status: 'active' as const };
  const site = {
    siteKey: DEMO_SITE_KEY,
    // The demo shop page and the widget dev server (apps/widget).
    allowedOrigins: ['http://127.0.0.1:5173', 'http://localhost:5173'],
    defaultLocale: 'cs',
    // What the agent may look up (B-07). `orders` comes with B-10.
    capabilities: ['products', 'pages'],
    settings: {
      handover: {
        email: 'info@demo-shop.example',
        phone: '+420 123 456 789',
        openingHours: 'pondělí–pátek 8:00–16:00',
      },
      privacyUrl: 'http://127.0.0.1:5173/ochrana-osobnich-udaju',
      shopUrl: 'http://127.0.0.1:5173/',
    },
  };
  await runWithTenant(db, DEMO_TENANT_ID, async (tx) => {
    await tx
      .insert(tenants)
      .values({ id: DEMO_TENANT_ID, ...tenant })
      .onConflictDoUpdate({ target: tenants.id, set: tenant });
    await tx
      .insert(sites)
      .values({ id: DEMO_SITE_ID, tenantId: DEMO_TENANT_ID, ...site })
      .onConflictDoUpdate({ target: sites.id, set: site });
  });
}
