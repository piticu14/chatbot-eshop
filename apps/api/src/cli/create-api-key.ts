import { connectDatabase, createApiKey } from '@eshop-chat/db';

/** `pnpm --filter api api-key <site key>`: a push API key; the dashboard makes them too (B-12). */
const [siteKey] = process.argv.slice(2).filter((a) => a !== '--');
const url = process.env.DATABASE_URL;
if (!siteKey || !url) throw new Error('Usage: pnpm --filter api api-key <site key>');

const database = await connectDatabase({ url, maxConnections: 1 });
try {
  const site = await database.resolveSite(siteKey);
  if (!site) throw new Error('Unknown site key');
  const { key } = await database.withTenant(site.tenantId, (tx) => createApiKey(tx, site));
  console.log(`${key}\nShown only once. Keep it on the shop's server, never in a web page.`);
} finally {
  await database.close();
}
