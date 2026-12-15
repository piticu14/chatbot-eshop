import type { CanonicalPage, CanonicalProduct } from '@eshop-chat/contracts';
import { and, eq, getTableColumns, inArray, isNull, sql } from 'drizzle-orm';
import { pages, products } from './schema.ts';
import type { TenantTx } from './tenant-scope.ts';

/** Where items come from. Always taken from the data source or API key, never from the items. */
export interface ItemOwner {
  tenantId: string;
  siteId: string;
  sourceId: string;
}
export type SaveResult = 'added' | 'changed' | 'unchanged';
export type ItemKind = 'product' | 'page';

const tableOf = { product: products, page: pages } as const;

/**
 * Saves items by their ID in the shop and writes only those whose content changed. An item keeps the
 * source that added it, even when another source updates it; a deleted item that returns belongs to
 * the source that brought it back.
 */
export function saveProducts(tx: TenantTx, owner: ItemOwner, items: CanonicalProduct[]) {
  return save(tx, 'product', owner, items, productRow);
}

export function savePages(tx: TenantTx, owner: ItemOwner, items: CanonicalPage[]) {
  return save(tx, 'page', owner, items, pageRow);
}

async function save<T extends { externalId: string; contentHash: string }>(
  tx: TenantTx,
  kind: ItemKind,
  owner: ItemOwner,
  items: T[],
  toRow: (item: T) => object,
): Promise<Map<string, SaveResult>> {
  const results = new Map<string, SaveResult>();
  // Sorted, so two writers lock rows in the same order and cannot deadlock.
  const unique = new Map(items.map((i) => [i.externalId, storable(i)]));
  const sorted = [...unique.values()].sort((a, b) => (a.externalId < b.externalId ? -1 : 1));
  if (sorted.length === 0) return results;

  const table = tableOf[kind];
  const ids = sorted.map((i) => i.externalId);
  const existing = await tx
    .select({ id: table.externalId, hash: table.contentHash, deletedAt: table.deletedAt })
    .from(table)
    .where(and(eq(table.siteId, owner.siteId), inArray(table.externalId, ids)));
  const alive = new Map(existing.filter((e) => !e.deletedAt).map((e) => [e.id, e.hash]));

  const rows = [];
  for (const item of sorted) {
    const hash = alive.get(item.externalId);
    const result =
      hash === undefined ? 'added' : hash === item.contentHash ? 'unchanged' : 'changed';
    results.set(item.externalId, result);
    if (result !== 'unchanged') rows.push({ ...toRow(item), ...owner });
  }
  if (rows.length === 0) return results;
  await tx
    .insert(table)
    .values(rows as never)
    .onConflictDoUpdate({
      target: [table.tenantId, table.siteId, table.externalId],
      set: updateSet(kind),
    });
  return results;
}

/** Overwrites every column with the new row's value, so removed fields become NULL. */
function updateSet(kind: ItemKind) {
  const table = tableOf[kind];
  const keep = new Set([
    'id',
    'tenantId',
    'siteId',
    'externalId',
    'createdAt',
    'updatedAt',
    'sourceId',
  ]);
  const columns = Object.entries(getTableColumns(table)).filter(([name]) => !keep.has(name));
  return {
    // `excluded.indexed_at` and `excluded.deleted_at` are NULL: indexed again, and no longer deleted.
    ...Object.fromEntries(
      columns.map(([name, column]) => [name, sql`excluded.${sql.identifier(column.name)}`]),
    ),
    updatedAt: new Date(),
    sourceId: sql`case when ${table.deletedAt} is null then coalesce(${table.sourceId}, excluded.source_id) else excluded.source_id end`,
  };
}

/** IDs of the source's current items, to find what a complete sync no longer contains. */
export async function listSourceItems(
  tx: TenantTx,
  kind: ItemKind,
  owner: ItemOwner,
): Promise<string[]> {
  const table = tableOf[kind];
  const rows = await tx
    .select({ id: table.externalId })
    .from(table)
    .where(
      and(
        eq(table.siteId, owner.siteId),
        eq(table.sourceId, owner.sourceId),
        isNull(table.deletedAt),
      ),
    );
  return rows.map((r) => r.id);
}

/**
 * Marks items as deleted; the row stays so the search index can follow (B-06). With `sourceId`, only
 * items of that source. Returns how many were deleted.
 */
export async function deleteItems(
  tx: TenantTx,
  kind: ItemKind,
  scope: { siteId: string; sourceId?: string },
  externalIds: string[],
): Promise<number> {
  if (externalIds.length === 0) return 0;
  const table = tableOf[kind];
  const result = await tx
    .update(table)
    .set({ deletedAt: new Date(), indexedAt: null })
    .where(
      and(
        eq(table.siteId, scope.siteId),
        scope.sourceId === undefined ? undefined : eq(table.sourceId, scope.sourceId),
        inArray(table.externalId, externalIds),
        isNull(table.deletedAt),
      ),
    );
  return result.rowCount ?? 0;
}

const synced = (i: CanonicalProduct | CanonicalPage) => ({
  externalId: i.externalId,
  url: i.url,
  language: i.language,
  sourceUpdatedAt: new Date(i.updatedAt),
  contentHash: i.contentHash,
});

const productRow = (p: CanonicalProduct) =>
  ({
    ...synced(p),
    groupId: p.groupId,
    sku: p.sku,
    ean: p.ean,
    name: p.name,
    description: p.description,
    imageUrl: p.imageUrl,
    priceAmount: p.price.amount,
    priceCurrency: p.price.currency,
    priceVatIncluded: p.price.vatIncluded,
    originalPrice: p.originalPrice,
    availability: p.availability,
    deliveryDays: p.deliveryDays,
    availableFrom: p.availableFrom,
    brand: p.brand,
    categoryPath: p.categoryPath,
    attributes: p.attributes,
    variants: p.variants,
  }) satisfies Partial<typeof products.$inferInsert>;

const pageRow = (p: CanonicalPage) =>
  ({
    ...synced(p),
    title: p.title,
    kind: p.kind,
    text: p.text,
    headingPath: p.headingPath,
  }) satisfies Partial<typeof pages.$inferInsert>;

/** Postgres stores neither NUL nor half surrogate pairs, and one bad item would fail its batch. */
function storable<T>(value: T): T {
  if (typeof value === 'string')
    return value.replaceAll('\0', '').replace(/\p{Surrogate}/gu, '\ufffd') as T;
  if (Array.isArray(value)) return value.map(storable) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [storable(k), storable(v)]),
    ) as T;
  }
  return value;
}
