import { createHash, randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { apiKeys, dataSources } from './schema.ts';
import type { TenantTx } from './tenant-scope.ts';

export const PUSH_CONNECTOR_ID = 'push';

export const hashApiKey = (key: string) => createHash('sha256').update(key).digest('hex');

/** Creates a push API key for a site. The key itself is returned once and never stored. */
export async function createApiKey(
  tx: TenantTx,
  site: { tenantId: string; siteId: string },
): Promise<{ id: string; key: string }> {
  const isPush = and(
    eq(dataSources.siteId, site.siteId),
    eq(dataSources.connectorId, PUSH_CONNECTOR_ID),
  );
  // All keys of a site share one push source, so replacing a key does not change who owns the items.
  let [source] = await tx.select({ id: dataSources.id }).from(dataSources).where(isPush).limit(1);
  source ??= (
    await tx
      .insert(dataSources)
      .values({ ...site, connectorId: PUSH_CONNECTOR_ID })
      .returning({ id: dataSources.id })
  )[0];
  if (!source) throw new Error('Could not create the push source');

  const key = `sk_live_${randomBytes(32).toString('base64url')}`;
  const [row] = await tx
    .insert(apiKeys)
    .values({ ...site, sourceId: source.id, keyHash: hashApiKey(key), hint: key.slice(-4) })
    .returning({ id: apiKeys.id });
  if (!row) throw new Error('Could not create the API key');
  return { id: row.id, key };
}
