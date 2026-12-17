import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { ItemKind } from './catalog.ts';
import { pages, products } from './schema.ts';
import type { TenantTx } from './tenant-scope.ts';

/**
 * Search index bookkeeping (B-06). `indexed_at` is NULL when an item was added, changed or deleted
 * since it was last written to the index; the worker writes it, then calls `markIndexed`.
 */

export type UnindexedProduct = typeof products.$inferSelect;
export type UnindexedPage = typeof pages.$inferSelect;

/** Items of a site waiting for the index, deleted ones included (they must leave the index). */
export async function listUnindexedProducts(
  tx: TenantTx,
  siteId: string,
  limit: number,
): Promise<UnindexedProduct[]> {
  return await tx
    .select()
    .from(products)
    .where(and(eq(products.siteId, siteId), isNull(products.indexedAt)))
    .orderBy(asc(products.id))
    .limit(limit);
}

export async function listUnindexedPages(
  tx: TenantTx,
  siteId: string,
  limit: number,
): Promise<UnindexedPage[]> {
  return await tx
    .select()
    .from(pages)
    .where(and(eq(pages.siteId, siteId), isNull(pages.indexedAt)))
    .orderBy(asc(pages.id))
    .limit(limit);
}

export interface IndexedVersion {
  id: string;
  contentHash: string;
  deletedAt: Date | null;
}

/**
 * Marks items as indexed, but only if they are still the version that was indexed: an item changed
 * or deleted by a sync in the meantime keeps `indexed_at` NULL and is indexed again. Returns how
 * many were marked.
 */
export async function markIndexed(
  tx: TenantTx,
  kind: ItemKind,
  items: IndexedVersion[],
): Promise<number> {
  if (items.length === 0) return 0;
  const table = kind === 'product' ? products : pages;
  const values = sql.join(
    items.map(
      (i) =>
        sql`(${i.id}::text, ${i.contentHash}::text, ${i.deletedAt?.toISOString() ?? null}::timestamptz)`,
    ),
    sql`, `,
  );
  const result = await tx.execute(sql`
    update ${table} set indexed_at = now()
    from (values ${values}) as v(id, content_hash, deleted_at)
    where ${table.id} = v.id
      and ${table.contentHash} = v.content_hash
      -- JavaScript dates have milliseconds; Postgres keeps microseconds.
      and date_trunc('milliseconds', ${table.deletedAt}) is not distinct from v.deleted_at
      and ${table.indexedAt} is null`);
  return result.rowCount ?? 0;
}

/** Queues every item of a site for indexing again, e.g. after a model or collection change. */
export async function resetIndexState(tx: TenantTx, siteId: string): Promise<number> {
  let total = 0;
  for (const table of [products, pages]) {
    const result = await tx.update(table).set({ indexedAt: null }).where(eq(table.siteId, siteId));
    total += result.rowCount ?? 0;
  }
  return total;
}
