import type { MerchantLocale, MerchantRole } from '@eshop-chat/contracts';
import type { Database } from '@eshop-chat/db';
import type { AuthDatabase } from '@eshop-chat/db/auth';
import { addLogContext } from '@eshop-chat/observability';
import type { Context, MiddlewareHandler } from 'hono';
import type { RequestIdVariables } from 'hono/request-id';
import { ApiError } from '../errors.ts';
import type { MerchantAuth } from './auth.ts';

export interface MerchantUser {
  id: string;
  name: string;
  email: string;
  locale: MerchantLocale;
}

/** Who is asking, from the session cookie; the tenant from their active organisation only. */
export interface MerchantScope {
  user: MerchantUser;
  organizationId: string;
  role: MerchantRole;
  tenantId: string;
  tenantStatus: 'active' | 'suspended' | 'closed';
}

export type MerchantEnv = {
  Variables: RequestIdVariables & { user: MerchantUser; organizationId?: string };
};
export type ScopedEnv = { Variables: MerchantEnv['Variables'] & { scope: MerchantScope } };

/**
 * Cookies make the browser send the session with any request to us, also one a foreign page starts.
 * Changes therefore need our dashboard as the `Origin` (all browsers send it on POST/PUT/PATCH/
 * DELETE), on top of SameSite=Lax cookies and JSON-only bodies.
 */
export function sameOriginWrites(dashboardOrigin: string): MiddlewareHandler {
  return async (c, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      if (c.req.header('origin') !== dashboardOrigin) {
        throw new ApiError(403, 'forbidden', 'Changes are accepted from the dashboard only');
      }
    }
    await next();
  };
}

export function requireSession(auth: MerchantAuth): MiddlewareHandler<MerchantEnv> {
  return async (c, next) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) throw new ApiError(401, 'not_signed_in', 'Please sign in');
    const user = session.user as typeof session.user & { locale?: string };
    c.set('user', {
      id: user.id,
      name: user.name,
      email: user.email,
      locale: user.locale === 'en' ? 'en' : 'cs',
    });
    const organizationId = session.session.activeOrganizationId;
    if (organizationId) c.set('organizationId', organizationId);
    await next();
  };
}

/**
 * The active organisation's tenant, checked against the person's membership on every request (a
 * removed member loses access at once). A missing tenant (the creation hook failed) is created here.
 */
export function requireTenant(
  database: Database,
  authDatabase: AuthDatabase,
): MiddlewareHandler<ScopedEnv> {
  return async (c, next) => {
    const user = c.get('user');
    const organizationId = c.get('organizationId');
    if (!organizationId) {
      throw new ApiError(409, 'no_organization', 'Create your shop first');
    }
    const role = await authDatabase.memberRole(organizationId, user.id);
    if (!role) throw new ApiError(409, 'no_organization', 'Create your shop first');
    let tenant = await database.resolveMerchantTenant(organizationId);
    if (!tenant) {
      const name = await authDatabase.organizationName(organizationId);
      if (!name) throw new ApiError(409, 'no_organization', 'Create your shop first');
      await database.syncMerchantTenant(organizationId, name);
      tenant = await database.resolveMerchantTenant(organizationId);
    }
    if (!tenant || tenant.tenantStatus === 'closed') {
      throw new ApiError(403, 'shop_inactive', 'This shop account is closed');
    }
    addLogContext({ tenantId: tenant.tenantId });
    c.set('scope', {
      user,
      organizationId,
      role,
      tenantId: tenant.tenantId,
      tenantStatus: tenant.tenantStatus,
    });
    await next();
  };
}

/** Owners and admins change things; members only look. */
export function assertCanEdit(c: Context<ScopedEnv>): MerchantScope {
  const scope = c.get('scope');
  if (scope.role === 'member') {
    throw new ApiError(403, 'forbidden', 'Only owners and admins can change this');
  }
  return scope;
}
