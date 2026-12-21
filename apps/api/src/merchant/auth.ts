import { type MerchantLocale, MerchantLocaleSchema } from '@eshop-chat/contracts';
import type { Database } from '@eshop-chat/db';
import type { AuthDatabase } from '@eshop-chat/db/auth';
import { type EmailKind, emailText, type Mailer } from '@eshop-chat/mail';
import { log } from '@eshop-chat/observability';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { organization } from 'better-auth/plugins';
import { logError } from '../errors.ts';

/** Set by our own mount from the client IP we trust (TRUSTED_PROXY_HOPS); a client's copy is dropped. */
export const CLIENT_IP_HEADER = 'x-eshop-client-ip';

/** ASSUMPTION (ADR 0013): one shop organisation per person as owner; more sites go inside it. */
const OWNED_ORGANIZATIONS = 1;

export interface MerchantAuthOptions {
  secret: string;
  /** The dashboard's public address; Better Auth serves `/api/auth` there (through our proxy). */
  baseUrl: string;
  authDatabase: AuthDatabase;
  database: Database;
  mailer: Mailer;
  /** Multiplies every limit below; only tests raise it (many browsers from one address). */
  rateLimitFactor?: number;
}

/**
 * Merchant sign-in (B-12, ADR 0013): Better Auth 1.7 with e-mail and password, verified e-mail
 * before the first sign-in, and the organization plugin (one organisation = one merchant team = one
 * tenant, ADR 0005). Sessions live in the `auth` schema; nothing here can read shop data.
 */
export function createMerchantAuth({
  secret,
  baseUrl,
  authDatabase,
  database,
  mailer,
  rateLimitFactor = 1,
}: MerchantAuthOptions) {
  const limit = (window: number, max: number) => ({ window, max: max * rateLimitFactor });
  const { db, schema } = authDatabase;
  const dashboard = new URL(baseUrl).origin;

  /**
   * Not awaited: answering before the mail server does keeps the response time the same whether an
   * address has an account or not. A failure is logged; the merchant can ask for the e-mail again.
   */
  const send = (to: string, locale: unknown, email: EmailKind) => {
    const language: MerchantLocale = MerchantLocaleSchema.catch('cs').parse(locale);
    void mailer
      .send({ to, ...emailText(email, language) })
      .catch((error: unknown) => logError(`E-mail ${email.kind} not sent`, error));
  };

  const syncTenant = async (org: { id: string; name: string }) => {
    const tenantId = await database.syncMerchantTenant(org.id, org.name);
    log.info('merchant tenant synced', { tenantId });
  };

  return betterAuth({
    appName: 'E-shop chat',
    baseURL: baseUrl,
    basePath: '/api/auth',
    secret,
    trustedOrigins: [dashboard],
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        organization: schema.organization,
        member: schema.member,
        invitation: schema.invitation,
        rateLimit: schema.rateLimit,
      },
    }),
    telemetry: { enabled: false },
    user: {
      additionalFields: {
        locale: { type: 'string', required: false, defaultValue: 'cs', input: true },
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      // ASSUMPTION (ADR 0013): 10 characters; Better Auth hashes with scrypt.
      minPasswordLength: 10,
      maxPasswordLength: 128,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 3600,
      sendResetPassword: async ({ user, url }) =>
        send(user.email, (user as { locale?: unknown }).locale, {
          kind: 'reset-password',
          name: user.name,
          url,
        }),
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: 24 * 3600,
      sendVerificationEmail: async ({ user, url }) =>
        send(user.email, (user as { locale?: unknown }).locale, {
          kind: 'verify-email',
          name: user.name,
          url,
        }),
    },
    session: {
      expiresIn: 7 * 24 * 3600,
      updateAge: 24 * 3600,
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      ...limit(60, 100),
      // ASSUMPTION (ADR 0013): per client IP.
      customRules: {
        '/sign-in/email': limit(60, 5),
        '/sign-up/email': limit(3600, 5),
        '/request-password-reset': limit(3600, 5),
        '/send-verification-email': limit(3600, 5),
        '/organization/invite-member': limit(3600, 20),
      },
    },
    advanced: {
      // Explicit: Better Auth skips both checks when NODE_ENV is "test", and the tests must see
      // what production does.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      cookiePrefix: 'eshop-chat',
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      useSecureCookies: baseUrl.startsWith('https:'),
    },
    databaseHooks: {
      user: {
        create: {
          // Only the two dashboard languages; anything else becomes Czech.
          before: async (user) => ({
            data: { ...user, locale: MerchantLocaleSchema.catch('cs').parse(user.locale) },
          }),
        },
      },
      session: {
        create: {
          // A new session starts in the person's first organisation, so the dashboard has a shop.
          before: async (session) => ({
            data: {
              ...session,
              activeOrganizationId: (await authDatabase.firstOrganization(session.userId)) ?? null,
            },
          }),
        },
      },
    },
    plugins: [
      organization({
        allowUserToCreateOrganization: async (user) => user.emailVerified,
        organizationLimit: async (user) =>
          (await authDatabase.ownedOrganizations(user.id)) >= OWNED_ORGANIZATIONS,
        creatorRole: 'owner',
        membershipLimit: 20,
        invitationLimit: 20,
        invitationExpiresIn: 48 * 3600,
        cancelPendingInvitationsOnReInvite: true,
        requireEmailVerificationOnInvitation: true,
        // Closing a shop deletes shop data too: the operator does that (data-protection §5).
        disableOrganizationDeletion: true,
        sendInvitationEmail: async (data) =>
          send(data.email, (data.inviter.user as { locale?: unknown }).locale, {
            kind: 'invitation',
            inviter: data.inviter.user.name,
            organization: data.organization.name,
            url: `${dashboard}/invitation/${encodeURIComponent(data.id)}`,
          }),
        organizationHooks: {
          // The tenant is created with the organisation. If this fails, the merchant API creates it
          // on the next request (requireTenant).
          afterCreateOrganization: async ({ organization: org }) => {
            await syncTenant(org).catch((e: unknown) => logError('Tenant not created', e));
          },
          afterUpdateOrganization: async ({ organization: org }) => {
            if (org) await syncTenant(org).catch((e: unknown) => logError('Tenant not renamed', e));
          },
        },
      }),
    ],
  });
}

export type MerchantAuth = ReturnType<typeof createMerchantAuth>;
