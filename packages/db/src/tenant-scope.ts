import { sql } from 'drizzle-orm';
import type { NodePgDatabase, NodePgTransaction } from 'drizzle-orm/node-postgres';
import type { ExtractTablesWithRelations } from 'drizzle-orm/relations';
import { assertTenantId } from './ids.ts';
import type * as schema from './schema.ts';

export type Db = NodePgDatabase<typeof schema>;
export type TenantTx = NodePgTransaction<typeof schema, ExtractTablesWithRelations<typeof schema>>;

/**
 * Runs `fn` in a transaction that sees only this tenant's rows. The setting is transaction-local, so
 * it is gone before the pooled connection is reused.
 */
export async function runWithTenant<T>(
  db: Db,
  tenantId: string,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  assertTenantId(tenantId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    return fn(tx);
  });
}
