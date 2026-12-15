/**
 * Track B database access (guide §5.2, ADR 0005). Only `connectDatabase()` opens connections, and it
 * exposes tenant data through `withTenant()` alone. Migrations and seeding: `src/cli/`.
 */
export { connectDatabase, type Database, type ResolvedSite } from './database.ts';
export { ID_PREFIXES, type IdKind, newId } from './ids.ts';
export * as schema from './schema.ts';
export type { TenantTx } from './tenant-scope.ts';
