/**
 * Track B database access (guide §5.2, ADR 0005). Only `connectDatabase()` opens connections, and it
 * exposes tenant data through `withTenant()` alone. Migrations and seeding: `src/cli/`.
 */
/** Query helpers for `withTenant()` callbacks, so callers use this package's Drizzle version. */
export { and, asc, desc, eq, inArray, ne } from 'drizzle-orm';
export { connectDatabase, type Database, type ResolvedSite } from './database.ts';
export { ID_PREFIXES, type IdKind, newId, newVisitorId } from './ids.ts';
export * as schema from './schema.ts';
export type { TenantTx } from './tenant-scope.ts';
