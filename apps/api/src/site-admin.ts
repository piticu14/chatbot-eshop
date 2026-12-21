import { newSiteSecret } from '@eshop-chat/connectors';
import { SiteSettingsSchema } from '@eshop-chat/contracts';
import { eq, type SecretBox, schema, type TenantTx } from '@eshop-chat/db';

/** Site changes shared by the CLIs and the merchant API (B-12). Call inside withTenant(). */

/**
 * Makes a new site secret (B-10) and stores it encrypted. Returns it once; undefined if the site has
 * one and `replace` is false. Replacing breaks the shop's signatures until it uses the new one.
 */
export async function createSiteSecret(
  tx: TenantTx,
  siteId: string,
  secrets: SecretBox,
  replace: boolean,
): Promise<string | undefined> {
  const [row] = await tx
    .select({ current: schema.sites.siteSecretEncrypted })
    .from(schema.sites)
    .where(eq(schema.sites.id, siteId));
  if (!row) throw new Error('Unknown site');
  if (row.current && !replace) return undefined;
  const secret = newSiteSecret();
  await tx
    .update(schema.sites)
    .set({ siteSecretEncrypted: secrets.encrypt(secret, siteId) })
    .where(eq(schema.sites.id, siteId));
  return secret;
}

/**
 * Turns order lookups on (the shop's webhook URL plus the `orders` capability) or off (B-10).
 * Returns whether the site has a secret, without which lookups cannot be signed.
 */
export async function setOrderLookup(
  tx: TenantTx,
  siteId: string,
  lookupUrl: string | undefined,
): Promise<{ hasSecret: boolean }> {
  const [row] = await tx
    .select({
      settings: schema.sites.settings,
      capabilities: schema.sites.capabilities,
      secret: schema.sites.siteSecretEncrypted,
    })
    .from(schema.sites)
    .where(eq(schema.sites.id, siteId));
  if (!row) throw new Error('Unknown site');
  const { orderLookupUrl: _, ...rest } = row.settings;
  const settings = lookupUrl ? { ...rest, orderLookupUrl: lookupUrl } : rest;
  // The other settings must stay valid; a broken site would lose its contact details.
  SiteSettingsSchema.parse(settings);
  const capabilities = row.capabilities.filter((c) => c !== 'orders');
  await tx
    .update(schema.sites)
    .set({ settings, capabilities: lookupUrl ? [...capabilities, 'orders'] : capabilities })
    .where(eq(schema.sites.id, siteId));
  return { hasSecret: !!row.secret };
}
