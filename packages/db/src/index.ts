/**
 * Track B database access (guide §5.2, ADR 0005). Only `connectDatabase()` opens connections, and it
 * exposes tenant data through `withTenant()` alone. Migrations and seeding: `src/cli/`.
 */
/** Query helpers for `withTenant()` callbacks, so callers use this package's Drizzle version. */
export { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
export { createApiKey, hashApiKey, PUSH_CONNECTOR_ID } from './api-keys.ts';
export {
  deleteItems,
  type ItemKind,
  type ItemOwner,
  listSourceItems,
  type SaveResult,
  savePages,
  saveProducts,
} from './catalog.ts';
export {
  connectDatabase,
  type Database,
  type DueSource,
  type MerchantTenant,
  type ResolvedApiKey,
  type ResolvedSite,
  type TenantRetention,
  type UnindexedSite,
  type UnsentBudgetAlert,
} from './database.ts';
export { ID_PREFIXES, type IdKind, newId, newVisitorId } from './ids.ts';
export {
  type IndexedVersion,
  listUnindexedPages,
  listUnindexedProducts,
  markIndexed,
  resetIndexState,
  type UnindexedPage,
  type UnindexedProduct,
} from './indexing.ts';
export * as schema from './schema.ts';
export {
  RETENTION_DAYS_MAX,
  RETENTION_DAYS_MIN,
  SHOP_DELETION_GRACE_DAYS,
  TOOL_CALL_RETENTION_DAYS,
} from './schema.ts';
export { createSecretBox, type SecretBox } from './secrets.ts';
export type { TenantTx } from './tenant-scope.ts';
