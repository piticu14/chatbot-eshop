import { sites, tenants } from './schema.ts';
import type { SecretBox } from './secrets.ts';
import { type Db, runWithTenant } from './tenant-scope.ts';

/** Fixed IDs, so local tokens and URLs survive a re-seed. The site key is public by design. */
export const DEMO_TENANT_ID = 'ten_01KCGJ0000DEM0TENANT000000';
export const DEMO_SITE_ID = 'site_01KCGJ0000DEM0S1TE00000000';
export const DEMO_SITE_KEY = 'pk_live_demo_local';
/**
 * The demo shop's site secret (B-10). Public on purpose: it exists only in local databases, so the
 * demo shop page and the evaluation can sign customers and check our order-lookup calls.
 */
export const DEMO_SITE_SECRET = 'ssk_demo_local_only_not_a_secret';
/** The demo shop's order-lookup webhook (apps/widget/demo/server.ts). */
export const DEMO_ORDER_LOOKUP_URL = 'http://127.0.0.1:5173/demo/order-lookup';

/**
 * Creates or refreshes the demo shop (the fixture shop in evals/fixtures/demo-shop). With the secret
 * box (SECRETS_ENCRYPTION_KEY), it also gets its site secret and order lookups (B-10).
 */
export async function seedDemo(db: Db, options: { secrets?: SecretBox } = {}): Promise<void> {
  const orders = options.secrets;
  const tenant = { name: 'Horská výbava Demo', status: 'active' as const };
  const site = {
    siteKey: DEMO_SITE_KEY,
    // The demo shop page and the widget dev server (apps/widget).
    allowedOrigins: ['http://127.0.0.1:5173', 'http://localhost:5173'],
    defaultLocale: 'cs',
    // What the agent may look up (B-07, B-10).
    capabilities: orders ? ['products', 'pages', 'orders'] : ['products', 'pages'],
    siteSecretEncrypted: orders ? orders.encrypt(DEMO_SITE_SECRET, DEMO_SITE_ID) : null,
    settings: {
      handover: {
        email: 'info@demo-shop.example',
        phone: '+420 123 456 789',
        openingHours: 'pondělí–pátek 8:00–16:00',
      },
      privacyUrl: 'http://127.0.0.1:5173/ochrana-osobnich-udaju',
      shopUrl: 'http://127.0.0.1:5173/',
      ...(orders ? { orderLookupUrl: DEMO_ORDER_LOOKUP_URL } : {}),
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
