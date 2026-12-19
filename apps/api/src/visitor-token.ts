import { errors, importPKCS8, importSPKI, jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import { ApiError } from './errors.ts';

/**
 * Visitor token (guide §5.4). The only source of tenant, site, visitor and customer identity. The
 * customer ID is in it only after the shop's signature was checked (B-10).
 */
const ALGORITHM = 'EdDSA';
const ISSUER = 'chat-api';
const SCOPE = 'chat';
export const TOKEN_LIFETIME_SECONDS = 30 * 60;

const ClaimsSchema = z.object({
  sub: z.string().startsWith('visitor:'),
  tenant_id: z.string().startsWith('ten_'),
  site_id: z.string().startsWith('site_'),
  scopes: z.array(z.string()).refine((scopes) => scopes.includes(SCOPE)),
  customer_id: z.string().min(1).max(200).optional(),
});

export interface Visitor {
  visitorId: string;
  tenantId: string;
  siteId: string;
  /** The shop's own customer ID, verified with the site secret when the session started. */
  customerId?: string | undefined;
}

export interface VisitorTokens {
  issue(visitor: Visitor): Promise<{ token: string; expiresAt: string }>;
  /** Throws 401 for a missing, tampered or expired token. */
  verify(authorization: string | undefined): Promise<Visitor>;
}

const pem = (label: string, base64: string) =>
  `-----BEGIN ${label}-----\n${base64}\n-----END ${label}-----`;

export async function createVisitorTokens(keys: {
  privateKey: string;
  publicKey: string;
}): Promise<VisitorTokens> {
  const privateKey = await importPKCS8(pem('PRIVATE KEY', keys.privateKey), ALGORITHM);
  const publicKey = await importSPKI(pem('PUBLIC KEY', keys.publicKey), ALGORITHM);

  const tokens: VisitorTokens = {
    async issue({ visitorId, tenantId, siteId, customerId }) {
      const now = Math.floor(Date.now() / 1000);
      const expires = now + TOKEN_LIFETIME_SECONDS;
      const token = await new SignJWT({
        tenant_id: tenantId,
        site_id: siteId,
        scopes: [SCOPE],
        ...(customerId ? { customer_id: customerId } : {}),
      })
        .setProtectedHeader({ alg: ALGORITHM })
        .setIssuer(ISSUER)
        .setAudience(ISSUER)
        .setSubject(visitorId)
        .setIssuedAt(now)
        .setExpirationTime(expires)
        .setJti(crypto.randomUUID())
        .sign(privateKey);
      return { token, expiresAt: new Date(expires * 1000).toISOString() };
    },
    async verify(authorization) {
      const token = authorization?.match(/^Bearer (\S+)$/i)?.[1];
      if (!token) throw new ApiError(401, 'invalid_token', 'Missing visitor token');
      try {
        const { payload } = await jwtVerify(token, publicKey, {
          algorithms: [ALGORITHM],
          issuer: ISSUER,
          audience: ISSUER,
          requiredClaims: ['exp', 'iat', 'jti'],
        });
        const claims = ClaimsSchema.parse(payload);
        return {
          visitorId: claims.sub,
          tenantId: claims.tenant_id,
          siteId: claims.site_id,
          ...(claims.customer_id ? { customerId: claims.customer_id } : {}),
        };
      } catch (error) {
        if (error instanceof errors.JWTExpired) {
          throw new ApiError(401, 'token_expired', 'Visitor token expired');
        }
        throw new ApiError(401, 'invalid_token', 'Invalid visitor token');
      }
    },
  };
  // A mismatched key pair must stop the start, not fail for every visitor later.
  const probe = await tokens.issue({
    visitorId: 'visitor:probe',
    tenantId: 'ten_',
    siteId: 'site_',
  });
  await tokens.verify(`Bearer ${probe.token}`).catch(() => {
    throw new Error('JWT_PRIVATE_KEY and JWT_PUBLIC_KEY do not belong together');
  });
  return tokens;
}
