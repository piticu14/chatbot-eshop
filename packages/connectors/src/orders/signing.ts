import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  CUSTOMER_SIGNATURE_MAX_AGE_SECONDS,
  type CustomerIdentity,
  SIGNATURE_CLOCK_SKEW_SECONDS,
  WEBHOOK_TOLERANCE_SECONDS,
} from '@eshop-chat/contracts';

/**
 * The two HMAC-SHA256 signatures of guide B-10 (ADR 0011). Both use the site secret as the key, as
 * the UTF-8 bytes of the whole string. docs/integration-guide/test-vectors.json fixes the format;
 * the PHP, JavaScript and Python examples are checked against the same vectors.
 */

const hmacHex = (secret: string, data: string) =>
  createHmac('sha256', Buffer.from(secret, 'utf8')).update(data, 'utf8').digest('hex');

/** Constant time; a malformed value is simply unequal. */
function sameHex(a: string, b: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(a) || !/^[0-9a-f]{64}$/.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

/** A new site secret: 32 random bytes, base64url, with a prefix that makes leaks easy to find. */
export function newSiteSecret(): string {
  return `ssk_${randomBytes(32).toString('base64url')}`;
}

/** What the shop computes for `init({ customer })`: `hex(HMAC(secret, id + "." + issuedAt))`. */
export function signCustomer(secret: string, id: string, issuedAt: number): string {
  return hmacHex(secret, `${id}.${issuedAt}`);
}

export type CustomerCheck = 'ok' | 'bad_signature' | 'expired' | 'not_yet_valid';

/** Checks a customer identity from `init()`. `now` in Unix seconds. */
export function verifyCustomer(
  secret: string,
  customer: CustomerIdentity,
  now: number,
): CustomerCheck {
  if (!sameHex(signCustomer(secret, customer.id, customer.issuedAt), customer.signature)) {
    return 'bad_signature';
  }
  if (customer.issuedAt > now + SIGNATURE_CLOCK_SKEW_SECONDS) return 'not_yet_valid';
  if (now - customer.issuedAt > CUSTOMER_SIGNATURE_MAX_AGE_SECONDS) return 'expired';
  return 'ok';
}

/**
 * Our signature on a webhook call: `t=<unix seconds>,v1=<hex HMAC(secret, t + "." + body)>`, where
 * body is the exact request body. The shop recomputes it and checks that `t` is recent.
 */
export function signWebhook(secret: string, body: string, timestamp: number): string {
  return `t=${timestamp},v1=${hmacHex(secret, `${timestamp}.${body}`)}`;
}

/** The shop's side of `signWebhook` (used by tests, the demo shop and the examples' reference). */
export function verifyWebhook(
  secret: string,
  header: string | undefined,
  body: string,
  now: number,
): boolean {
  const parts = Object.fromEntries(
    (header ?? '').split(',').map((p) => {
      const i = p.indexOf('=');
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    }),
  );
  const t = Number(parts.t);
  if (!Number.isInteger(t) || Math.abs(now - t) > WEBHOOK_TOLERANCE_SECONDS) return false;
  return sameHex(hmacHex(secret, `${t}.${body}`), parts.v1 ?? '');
}
