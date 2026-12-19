import { HttpUrlSchema, SiteSettingsSchema } from '@eshop-chat/contracts';
import { connectDatabase, eq, schema } from '@eshop-chat/db';

/**
 * `pnpm --filter api order-lookup <site key> <https URL | off>`: turns order lookups on or off for a
 * site (B-10), until the dashboard exists (B-12). On: stores the shop's webhook URL and adds the
 * `orders` capability. The site also needs a secret (`site-secret`).
 */
const [siteKey, target] = process.argv.slice(2).filter((a) => a !== '--');
const url = process.env.DATABASE_URL;
if (!siteKey || !target || !url) {
  throw new Error('Usage: pnpm --filter api order-lookup <site key> <https URL | off>');
}
const lookupUrl = target === 'off' ? undefined : HttpUrlSchema.parse(target);

const database = await connectDatabase({ url, maxConnections: 1 });
try {
  const site = await database.resolveSite(siteKey);
  if (!site) throw new Error('Unknown site key');
  const hasSecret = await database.withTenant(site.tenantId, async (tx) => {
    const [row] = await tx
      .select({
        settings: schema.sites.settings,
        capabilities: schema.sites.capabilities,
        secret: schema.sites.siteSecretEncrypted,
      })
      .from(schema.sites)
      .where(eq(schema.sites.id, site.siteId));
    if (!row) throw new Error('Unknown site');
    const { orderLookupUrl: _, ...rest } = row.settings;
    const settings = lookupUrl ? { ...rest, orderLookupUrl: lookupUrl } : rest;
    // The other settings must stay valid; a broken site would lose its contact details.
    SiteSettingsSchema.parse(settings);
    const capabilities = row.capabilities.filter((c) => c !== 'orders');
    await tx
      .update(schema.sites)
      .set({ settings, capabilities: lookupUrl ? [...capabilities, 'orders'] : capabilities })
      .where(eq(schema.sites.id, site.siteId));
    return !!row.secret;
  });
  console.log(lookupUrl ? `Order lookups on: ${lookupUrl}` : 'Order lookups off');
  if (lookupUrl && !hasSecret) {
    console.warn('The site has no secret yet: run `pnpm --filter api site-secret <site key>`.');
  }
} finally {
  await database.close();
}
