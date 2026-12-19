import { z } from 'zod';
import { CanonicalOrderSchema } from './catalog.ts';

/**
 * Customer identity and the order-lookup webhook (guide B-10, ADR 0011). Field names here are the
 * public contract with merchants: change them only with a new contract version.
 */

/** A verified customer sign-in lasts this long after the shop signed it. */
export const CUSTOMER_SIGNATURE_MAX_AGE_SECONDS = 24 * 60 * 60;
/** Clock difference we accept for signatures dated in the future. */
export const SIGNATURE_CLOCK_SKEW_SECONDS = 5 * 60;
/** How old our webhook signature may be when the shop checks it. */
export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;
/** The header that carries our signature on webhook calls. */
export const WEBHOOK_SIGNATURE_HEADER = 'x-eshopchat-signature';

const HexSha256 = z.string().regex(/^[0-9a-f]{64}$/, 'lowercase hex HMAC-SHA256');

/**
 * What the shop passes to `init({ customer })` for a signed-in customer: its own customer ID, the
 * time of signing (Unix seconds) and `hex(HMAC-SHA256(siteSecret, id + "." + issuedAt))`.
 */
export const CustomerIdentitySchema = z.strictObject({
  id: z.string().min(1).max(200),
  issuedAt: z.int().positive(),
  signature: HexSha256,
});
export type CustomerIdentity = z.infer<typeof CustomerIdentitySchema>;

/**
 * Our request to the shop's order-lookup URL. Exactly one proof: the e-mail the shopper gave for the
 * order, or the customer ID the shop signed in `init()`. The shop must check that the order belongs
 * to it and answer `{ "order": null }` otherwise.
 */
export const OrderLookupRequestSchema = z.union([
  z.strictObject({
    type: z.literal('order_lookup'),
    requestId: z.string().min(1).max(100),
    orderNumber: z.string().min(1).max(100),
    email: z.string().min(3).max(320),
  }),
  z.strictObject({
    type: z.literal('order_lookup'),
    requestId: z.string().min(1).max(100),
    orderNumber: z.string().min(1).max(100),
    customerId: z.string().min(1).max(200),
  }),
]);
export type OrderLookupRequest = z.infer<typeof OrderLookupRequestSchema>;

/**
 * The shop's answer, HTTP 200 in both cases. `order: null` when nothing matches: the shop must not say
 * whether the number or the proof was wrong. Strict: extra fields fail the lookup instead of reaching
 * the assistant (data minimisation, ADR 0004).
 */
export const OrderLookupResponseSchema = z.strictObject({
  order: CanonicalOrderSchema.nullable(),
});
export type OrderLookupResponse = z.infer<typeof OrderLookupResponseSchema>;
