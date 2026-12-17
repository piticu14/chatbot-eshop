import { logError } from './errors.ts';

/**
 * Cloudflare Turnstile (guide B-08). The widget shows the challenge only when an IP looks abusive;
 * the API then checks the token with siteverify before it issues a session.
 * https://developers.cloudflare.com/turnstile/get-started/server-side-validation/ (2026-12-17)
 */
export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
/** Tokens are at most 2,048 characters (Cloudflare). */
export const MAX_CHALLENGE_TOKEN_LENGTH = 2048;

/** Cloudflare's published test secrets. Their answers always name `example.com` as the hostname. */
const TEST_SECRETS = new Set([
  '1x0000000000000000000000000000000AA',
  '2x0000000000000000000000000000000AA',
  '3x0000000000000000000000000000000AA',
]);

export interface ChallengeVerifier {
  /** True only for a fresh, unused token solved on `hostname` (the shop page the widget runs on). */
  verify(token: string, input: { ip: string; hostname: string }): Promise<boolean>;
}

interface SiteverifyResponse {
  success: boolean;
  hostname?: string;
  'error-codes'?: string[];
}

export function createTurnstileVerifier(
  secret: string,
  fetchImpl: typeof fetch = fetch,
): ChallengeVerifier {
  const testKeys = TEST_SECRETS.has(secret);
  return {
    async verify(token, { ip, hostname }) {
      let result: SiteverifyResponse;
      try {
        const response = await fetchImpl(SITEVERIFY_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            secret,
            response: token,
            remoteip: ip,
            idempotency_key: crypto.randomUUID(),
          }),
          signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) throw new Error(`siteverify HTTP ${response.status}`);
        result = (await response.json()) as SiteverifyResponse;
      } catch (error) {
        // Fail closed: an unverifiable token is not a pass. The shopper can try again.
        logError('Turnstile verification failed', error);
        return false;
      }
      if (!result.success) return false;
      // A token solved on another website must not open a session for this shop.
      return testKeys || result.hostname === hostname;
    },
  };
}
