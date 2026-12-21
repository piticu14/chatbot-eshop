import type { OrderStatusResult, ShopTools } from '@eshop-chat/agent';
import { type OrderLookup, OrderLookupError, verifyCustomer } from '@eshop-chat/connectors';
import type { CustomerIdentity } from '@eshop-chat/contracts';
import { type Database, eq, type SecretBox, schema } from '@eshop-chat/db';
import { log } from '@eshop-chat/observability';
import { ApiError } from './errors.ts';
import { HOUR_MS, type RateLimiter } from './rate-limit.ts';

/**
 * Customer identity and order lookups (guide B-10, §4.3 rule 6, ADR 0011). Only this module reads the
 * site secret. An order is looked up only with a proof: the e-mail the shopper gave, or the customer
 * ID the shop signed and we checked when the session started.
 */

export interface OrderSupport {
  secrets: SecretBox;
  lookup: OrderLookup;
}

export interface OrderLimits {
  RATE_LIMIT_ORDER_LOOKUPS_PER_VISITOR_HOUR: number;
  RATE_LIMIT_ORDER_LOOKUPS_PER_SITE_HOUR: number;
}

/** The same refusal for every reason, so the shop's secret cannot be probed. */
const notVerified = () =>
  new ApiError(403, 'customer_not_verified', "The shop's customer signature is not valid");

async function siteSecret(
  database: Database,
  secrets: SecretBox,
  site: { tenantId: string; siteId: string },
): Promise<string | undefined> {
  const [row] = await database.withTenant(site.tenantId, (tx) =>
    tx
      .select({ secret: schema.sites.siteSecretEncrypted })
      .from(schema.sites)
      .where(eq(schema.sites.id, site.siteId)),
  );
  return row?.secret ? (secrets.decrypt(row.secret, site.siteId) as string) : undefined;
}

/** Checks the shop's signature on `init({ customer })`. Returns the customer ID or throws 403. */
export async function verifiedCustomerId(
  database: Database,
  orders: OrderSupport | undefined,
  site: { tenantId: string; siteId: string },
  customer: CustomerIdentity,
): Promise<string> {
  const secret = orders && (await siteSecret(database, orders.secrets, site));
  if (!secret) {
    log.warn('Customer sign-in without a site secret', { siteId: site.siteId });
    throw notVerified();
  }
  const check = verifyCustomer(secret, customer, Math.floor(Date.now() / 1000));
  if (check !== 'ok') {
    // The reason helps the merchant; the customer ID stays out of the log.
    log.warn('Customer sign-in refused', { siteId: site.siteId, reason: check });
    throw notVerified();
  }
  return customer.id;
}

/** `conversations.customer_ref`: a keyed hash per tenant, never the shop's customer ID. */
export const customerRef = (secrets: SecretBox, tenantId: string, customerId: string) =>
  secrets.hash(`${tenantId}:${customerId}`, 'customer-ref');

/** `get_order_status` for one request, bound to its site, visitor and verified customer. */
export function orderStatusLookup(options: {
  orders: OrderSupport;
  limits: OrderLimits;
  rateLimiter: RateLimiter;
  site: { siteId: string; url: string; secretEncrypted: string };
  visitor: { visitorId: string; customerId?: string | undefined };
}): NonNullable<ShopTools['getOrderStatus']> {
  const { orders, limits, rateLimiter, site, visitor } = options;
  return async (input, signal): Promise<OrderStatusResult> => {
    // An e-mail is a proof on its own; otherwise only the customer the shop signed. Never the number.
    const proof = input.email
      ? { email: input.email }
      : visitor.customerId
        ? { customerId: visitor.customerId }
        : undefined;
    if (!proof) return { kind: 'needs_verification' };
    try {
      await rateLimiter.hit(
        'order-lookup-visitor',
        visitor.visitorId,
        limits.RATE_LIMIT_ORDER_LOOKUPS_PER_VISITOR_HOUR,
        HOUR_MS,
      );
      await rateLimiter.hit(
        'order-lookup-site',
        site.siteId,
        limits.RATE_LIMIT_ORDER_LOOKUPS_PER_SITE_HOUR,
        HOUR_MS,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) return { kind: 'too_many_lookups' };
      throw error;
    }
    try {
      const order = await orders.lookup({
        url: site.url,
        secret: orders.secrets.decrypt(site.secretEncrypted, site.siteId) as string,
        orderNumber: input.orderNumber,
        proof,
        signal,
      });
      return order ? { kind: 'found', order } : { kind: 'not_found' };
    } catch (error) {
      if (signal.aborted) throw error;
      const message = error instanceof OrderLookupError ? error.message : String(error);
      log.error('Order lookup failed', { siteId: site.siteId, message });
      return { kind: 'unavailable' };
    }
  };
}
