import { redact } from '@eshop-chat/contracts';
import { and, asc, count, eq, inArray, like } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as authSchema from './auth-schema.ts';

/**
 * Merchant accounts (B-12, ADR 0013), imported as `@eshop-chat/db/auth`. The connection uses the
 * auth login user (DATABASE_AUTH_URL), which can use the `auth` schema and nothing else. Better Auth
 * gets `db` and `schema`; the API and worker use the two lookups.
 */
export type AuthDb = NodePgDatabase<typeof authSchema>;

export const MERCHANT_ROLES = ['owner', 'admin', 'member'] as const;
export type MerchantRole = (typeof MERCHANT_ROLES)[number];

export interface OrganizationContact {
  email: string;
  name: string;
  locale: string;
}

export interface AuthDatabase {
  db: AuthDb;
  schema: typeof authSchema;
  /** The person's role in the organisation, or undefined if they are not a member. */
  memberRole(organizationId: string, userId: string): Promise<MerchantRole | undefined>;
  /** Name of an organisation (to recreate a missing tenant). */
  organizationName(organizationId: string): Promise<string | undefined>;
  /** Owners and admins with a verified e-mail: who gets the budget warnings. */
  organizationContacts(organizationId: string): Promise<OrganizationContact[]>;
  /** How many organisations the person owns (the limit on new shops). */
  ownedOrganizations(userId: string): Promise<number>;
  /** The organisation the person joined first, where a new session starts. */
  firstOrganization(userId: string): Promise<string | undefined>;
  close(): Promise<void>;
}

export async function connectAuthDatabase(options: {
  url: string;
  maxConnections?: number;
}): Promise<AuthDatabase> {
  const pool = new pg.Pool({ connectionString: options.url, max: options.maxConnections ?? 5 });
  pool.on('error', (error) =>
    console.error('Idle auth database connection failed:', redact(error.message)),
  );
  try {
    await assertAuthUser(pool);
  } catch (error) {
    await pool.end();
    throw error;
  }
  const db = drizzle({ client: pool, schema: authSchema });
  const { member, organization, user } = authSchema;

  return {
    db,
    schema: authSchema,
    async memberRole(organizationId, userId) {
      const [row] = await db
        .select({ role: member.role })
        .from(member)
        .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)));
      // Better Auth stores several roles comma-separated; the strongest one counts.
      const roles = row?.role.split(',').map((r) => r.trim()) ?? [];
      return MERCHANT_ROLES.find((r) => roles.includes(r));
    },
    async organizationName(organizationId) {
      const [row] = await db
        .select({ name: organization.name })
        .from(organization)
        .where(eq(organization.id, organizationId));
      return row?.name;
    },
    async organizationContacts(organizationId) {
      const rows = await db
        .select({ email: user.email, name: user.name, locale: user.locale, role: member.role })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .where(
          and(
            eq(member.organizationId, organizationId),
            inArray(member.role, ['owner', 'admin']),
            eq(user.emailVerified, true),
          ),
        );
      return rows.map(({ role: _, ...contact }) => contact);
    },
    async ownedOrganizations(userId) {
      const [row] = await db
        .select({ n: count() })
        .from(member)
        .where(and(eq(member.userId, userId), like(member.role, '%owner%')));
      return row?.n ?? 0;
    },
    async firstOrganization(userId) {
      const [row] = await db
        .select({ id: member.organizationId })
        .from(member)
        .where(eq(member.userId, userId))
        .orderBy(asc(member.createdAt))
        .limit(1);
      return row?.id;
    },
    close: () => pool.end(),
  };
}

/**
 * Startup fails unless the user belongs to chat_auth and has no other rights: not a superuser, no
 * BYPASSRLS, owns nothing, and is not the app or metrics user (which would mix the two sides).
 */
async function assertAuthUser(pool: pg.Pool): Promise<void> {
  const { rows } = await pool.query<{ unsafe: boolean; auth: boolean }>(`
    select
      exists (
        select from pg_roles r
        where pg_has_role(current_user, r.oid, 'member')
          and (r.rolsuper or r.rolbypassrls
            or r.rolname in ('chat_app', 'chat_metrics', 'chat_metrics_owner', 'chat_resolver',
                             'chat_tenant_writer')
            or exists (select from pg_class c where c.relowner = r.oid
                       and c.relnamespace in ('public'::regnamespace, 'auth'::regnamespace)))
      ) as unsafe,
      pg_has_role(current_user, 'chat_auth', 'member') as auth`);
  if (rows[0]?.unsafe !== false || rows[0]?.auth !== true) {
    throw new Error('DATABASE_AUTH_URL must use the merchant-account user (chat_auth) only');
  }
}
