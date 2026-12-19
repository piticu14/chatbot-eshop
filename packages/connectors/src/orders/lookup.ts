import { randomUUID } from 'node:crypto';
import {
  type CanonicalOrder,
  OrderLookupRequestSchema,
  OrderLookupResponseSchema,
  WEBHOOK_SIGNATURE_HEADER,
} from '@eshop-chat/contracts';
import { FetchError, type SafeFetch } from '../safe-fetch.ts';
import { signWebhook } from './signing.ts';

/**
 * The order-lookup webhook client (guide B-10, ADR 0011): one signed POST to the URL the merchant
 * configured, through the SSRF-safe fetch. The answer must match `OrderLookupResponseSchema`
 * exactly; anything else is an error, never passed on to the assistant.
 */

export const ORDER_LOOKUP_TIMEOUT_MS = 5_000;
export const ORDER_LOOKUP_MAX_BYTES = 64 * 1024;

export type OrderProof = { email: string } | { customerId: string };

export interface OrderLookupCall {
  url: string;
  secret: string;
  orderNumber: string;
  proof: OrderProof;
  signal?: AbortSignal;
}

export type OrderLookup = (call: OrderLookupCall) => Promise<CanonicalOrder | null>;

/** Why a lookup failed. The message is safe to log: it never contains the URL or the body. */
export class OrderLookupError extends Error {
  override readonly name = 'OrderLookupError';
}

export function createOrderLookup(options: { fetch: SafeFetch; now?: () => number }): OrderLookup {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  return async ({ url, secret, orderNumber, proof, signal }) => {
    const request = OrderLookupRequestSchema.parse({
      type: 'order_lookup',
      requestId: randomUUID(),
      orderNumber,
      ...proof,
    });
    const body = JSON.stringify(request);
    let response: Awaited<ReturnType<SafeFetch>>;
    try {
      response = await options.fetch(url, {
        method: 'POST',
        body,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          [WEBHOOK_SIGNATURE_HEADER]: signWebhook(secret, body, now()),
        },
        maxBytes: ORDER_LOOKUP_MAX_BYTES,
        timeoutMs: ORDER_LOOKUP_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (error instanceof FetchError) throw new OrderLookupError(error.message, { cause: error });
      throw error;
    }
    if (response.status !== 200) {
      response.discard();
      throw new OrderLookupError(`The order lookup answered HTTP ${response.status}`);
    }
    const chunks: Uint8Array[] = [];
    try {
      for await (const chunk of response.body) chunks.push(chunk);
    } catch (error) {
      if (error instanceof FetchError) throw new OrderLookupError(error.message, { cause: error });
      throw error;
    }
    let json: unknown;
    try {
      json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new OrderLookupError('The order lookup did not answer JSON');
    }
    const parsed = OrderLookupResponseSchema.safeParse(json);
    if (!parsed.success) {
      // Paths only: the values can be the customer's data.
      const fields = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || '(root)'))];
      throw new OrderLookupError(
        `The order lookup answer does not match the contract: ${fields.join(', ')}`,
      );
    }
    // The shop answered for this number only; another order is a broken integration, not data.
    if (parsed.data.order && parsed.data.order.number !== orderNumber) {
      throw new OrderLookupError('The order lookup answered with a different order number');
    }
    return parsed.data.order;
  };
}
