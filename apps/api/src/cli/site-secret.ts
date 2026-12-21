import { connectDatabase, createSecretBox } from '@eshop-chat/db';
import { createSiteSecret } from '../site-admin.ts';

/**
 * `pnpm --filter api site-secret <site key> [--replace]`: the site secret the shop signs customers
 * with and checks our order-lookup calls with (B-10). The dashboard does the same (B-12). Stored
 * encrypted; shown once. Replacing it breaks the shop's signatures until the shop uses the new one.
 */
const args = process.argv.slice(2).filter((a) => a !== '--');
const siteKey = args.find((a) => !a.startsWith('--'));
const replace = args.includes('--replace');
const { DATABASE_URL: url, SECRETS_ENCRYPTION_KEY: key } = process.env;
if (!siteKey || !url || !key) {
  throw new Error('Usage: pnpm --filter api site-secret <site key> [--replace] (needs .env)');
}

const database = await connectDatabase({ url, maxConnections: 1 });
try {
  const site = await database.resolveSite(siteKey);
  if (!site) throw new Error('Unknown site key');
  const secret = await database.withTenant(site.tenantId, (tx) =>
    createSiteSecret(tx, site.siteId, createSecretBox(key), replace),
  );
  if (!secret) {
    throw new Error(
      'This site has a secret already. Add --replace to make a new one (the old one stops working).',
    );
  }
  console.log(`${secret}\nShown only once. Keep it on the shop's server, never in a web page.`);
} finally {
  await database.close();
}
