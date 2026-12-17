import {
  type Database,
  type IndexedVersion,
  type ItemKind,
  listUnindexedPages,
  listUnindexedProducts,
  markIndexed,
  type TenantTx,
  type UnindexedPage,
  type UnindexedProduct,
} from '@eshop-chat/db';
import { type IndexItem, pageItem, productItem, type SearchIndex } from '@eshop-chat/retrieval';

export interface IndexDependencies {
  database: Pick<Database, 'withTenant'>;
  index: Pick<SearchIndex, 'upsertItems' | 'removeItems'>;
}

export interface IndexRequest {
  tenantId: string;
  siteId: string;
  signal?: AbortSignal;
}

export interface IndexSummary {
  /** Items written to the search index. */
  indexed: number;
  /** Deleted items removed from it. */
  removed: number;
  /** Items that changed again while being indexed; the next run takes them. */
  changedMeanwhile: number;
}

/** Items per round: one embedding request for products, a few for pages. */
const BATCH_SIZE = 100;
/** Rounds per job, so one huge shop cannot hold a worker forever; the next scan continues. */
const MAX_ROUNDS = 200;

/**
 * Brings the search index of one site up to date: everything with `indexed_at` NULL is written or
 * removed, then marked. Database reads run in short tenant transactions; embedding and Qdrant calls
 * run outside them. Idempotent: running it twice on unchanged data writes nothing the second time.
 */
export async function indexSite(
  deps: IndexDependencies,
  request: IndexRequest,
): Promise<IndexSummary> {
  const { database, index } = deps;
  const { tenantId, siteId, signal } = request;
  const scope = { tenantId, siteId };
  const summary: IndexSummary = { indexed: 0, removed: 0, changedMeanwhile: 0 };

  const run = async <R extends IndexedVersion>(
    kind: ItemKind,
    load: (tx: TenantTx) => Promise<R[]>,
    toItem: (row: R) => IndexItem,
  ) => {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      signal?.throwIfAborted();
      const rows = await database.withTenant(tenantId, load);
      if (rows.length === 0) return;

      const alive = rows.filter((r) => !r.deletedAt);
      const gone = rows.filter((r) => r.deletedAt).map((r) => r.id);
      await index.upsertItems(scope, alive.map(toItem), signal);
      await index.removeItems(scope, gone);

      const marked = await database.withTenant(tenantId, (tx) => markIndexed(tx, kind, rows));
      summary.indexed += alive.length;
      summary.removed += gone.length;
      summary.changedMeanwhile += rows.length - marked;
      // Nothing could be marked: every row changed meanwhile. Leave them to the next scan instead of
      // spinning on a source that is rewriting them.
      if (marked === 0) return;
    }
  };

  await run<UnindexedProduct>(
    'product',
    (tx) => listUnindexedProducts(tx, siteId, BATCH_SIZE),
    productItem,
  );
  await run<UnindexedPage>('page', (tx) => listUnindexedPages(tx, siteId, BATCH_SIZE), pageItem);
  return summary;
}
