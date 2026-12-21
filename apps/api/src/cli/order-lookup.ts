import { HttpUrlSchema } from '@eshop-chat/contracts';
import { connectDatabase } from '@eshop-chat/db';
import { setOrderLookup } from '../site-admin.ts';

/**
 * `pnpm --filter api order-lookup <site key> <https URL | off>`: turns order lookups on or off for a
 * site (B-10); the dashboard does the same (B-12). On: stores the shop's webhook URL and adds the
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
  const { hasSecret } = await database.withTenant(site.tenantId, (tx) =>
    setOrderLookup(tx, site.siteId, lookupUrl),
  );
  console.log(lookupUrl ? `Order lookups on: ${lookupUrl}` : 'Order lookups off');
  if (lookupUrl && !hasSecret) {
    console.warn('The site has no secret yet: run `pnpm --filter api site-secret <site key>`.');
  }
} finally {
  await database.close();
}
