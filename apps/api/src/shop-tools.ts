import type {
  Capability,
  PageInfo,
  ProductInfo,
  ProductSearchResult,
  SearchProductsInput,
  ShopTools,
} from '@eshop-chat/agent';
import type { Availability, Money } from '@eshop-chat/contracts';
import { and, type Database, eq, inArray, isNull, or, schema, type TenantTx } from '@eshop-chat/db';
import type { SearchIndex } from '@eshop-chat/retrieval';

/**
 * The agent's lookups for one shop (guide B-07). Built per request from the verified visitor token:
 * every search is scoped to its tenant and site, every database read runs in `withTenant()`.
 * The index finds candidates; current price, stock and sizes always come from Postgres, because the
 * index can be a few minutes behind.
 */
const { products } = schema;
type ProductRow = typeof products.$inferSelect;

const MATCHES = 5;
const ALTERNATIVES = 3;
/** Attribute names that hold a size, in the languages our feeds use. */
const SIZE_KEY = /^(velikost|veľkosť|size|größe|grösse|taille|rozmiar)$/i;

export function createShopTools(options: {
  database: Database;
  index: SearchIndex;
  tenantId: string;
  siteId: string;
  capabilities: readonly Capability[];
  /** `get_order_status`, already bound to this site, visitor and verified customer (B-10). */
  getOrderStatus?: ShopTools['getOrderStatus'];
}): ShopTools {
  const { database, index, tenantId, siteId } = options;
  const scope = { tenantId, siteId };

  const loadProducts = (keys: string[]) =>
    database.withTenant(tenantId, (tx: TenantTx) =>
      tx
        .select()
        .from(products)
        .where(
          and(
            eq(products.siteId, siteId),
            isNull(products.deletedAt),
            or(
              inArray(products.groupId, keys),
              and(isNull(products.groupId), inArray(products.externalId, keys)),
            ),
          ),
        ),
    );

  return {
    capabilities: options.capabilities,
    ...(options.getOrderStatus ? { getOrderStatus: options.getOrderStatus } : {}),

    async searchProducts(input, signal): Promise<ProductSearchResult> {
      const search = (category: string | undefined) =>
        index.search({
          type: 'product',
          ...scope,
          query: input.query,
          limit: 8,
          filters: {
            ...(input.maxPrice !== undefined ? { maxPrice: input.maxPrice } : {}),
            ...(category ? { category } : {}),
            // With a size, stock is checked per size below: the index knows only the ranked variant.
            ...(input.inStock && !input.size ? { inStock: true } : {}),
          },
          signal,
        });
      let hits = await search(input.category);
      // Models guess category names; a guess that matches nothing must not hide every product.
      if (hits.length === 0 && input.category) hits = await search(undefined);
      if (hits.length === 0) return { matches: [], alternatives: [] };
      const rows = groupRows(await loadProducts([...new Set(hits.map((h) => h.productKey))]));
      const matches: ProductInfo[] = [];
      const alternatives: ProductInfo[] = [];
      for (const hit of hits) {
        const group = rows.get(hit.productKey);
        if (!group) continue; // deleted since it was indexed
        const product = describe(group, input, hit.externalId, hit.rerankScore);
        if (product.notMatching?.length) alternatives.push(product);
        else matches.push(product);
      }
      return {
        matches: matches.slice(0, MATCHES),
        alternatives: alternatives.slice(0, ALTERNATIVES),
      };
    },

    async getProduct(externalId) {
      const found = await database.withTenant(tenantId, (tx) =>
        tx
          .select({ groupId: products.groupId, externalId: products.externalId })
          .from(products)
          .where(
            and(
              eq(products.siteId, siteId),
              isNull(products.deletedAt),
              or(eq(products.externalId, externalId), eq(products.groupId, externalId)),
            ),
          )
          .limit(1),
      );
      const row = found[0];
      if (!row) return undefined;
      const key = row.groupId ?? row.externalId;
      const group = groupRows(await loadProducts([key])).get(key);
      return group ? describe(group, { query: '' }, externalId, undefined, true) : undefined;
    },

    async searchPages(query, signal): Promise<PageInfo[]> {
      const hits = await index.search({ type: 'page', ...scope, query, limit: 5, signal });
      return hits.map((h) => ({
        id: h.externalId,
        title: h.title,
        url: h.url,
        text: h.text,
        ...(h.rerankScore !== undefined ? { relevance: h.rerankScore } : {}),
      }));
    },
  };
}

function groupRows(rows: ProductRow[]): Map<string, ProductRow[]> {
  const out = new Map<string, ProductRow[]>();
  for (const row of rows) {
    const key = row.groupId ?? row.externalId;
    out.set(key, [...(out.get(key) ?? []), row]);
  }
  return out;
}

interface Variant {
  size: string;
  availability: Availability;
  row: ProductRow;
  url: string;
  price: Money;
}

const sizeOf = (attributes: Record<string, string> | null | undefined) =>
  Object.entries(attributes ?? {}).find(([k]) => SIZE_KEY.test(k))?.[1];
const normalSize = (size: string) =>
  size
    .toLowerCase()
    .replace(/^(vel\.?|velikost|size)\s*/, '')
    .replace(/\s+/g, '');
const money = (row: ProductRow): Money => ({
  amount: row.priceAmount,
  currency: row.priceCurrency,
  vatIncluded: row.priceVatIncluded,
});

/** Sizes as rows of one product group, or as variants inside one row. */
function variantsOf(rows: ProductRow[]): Variant[] {
  return rows.flatMap((row) => {
    const own = sizeOf(row.attributes);
    if (own)
      return [{ size: own, availability: row.availability, row, url: row.url, price: money(row) }];
    return (row.variants ?? []).flatMap((v) => {
      const size = sizeOf(v.attributes);
      return size
        ? [
            {
              size,
              availability: v.availability ?? row.availability,
              row,
              url: v.url ?? row.url,
              price: v.price ?? money(row),
            },
          ]
        : [];
    });
  });
}

/**
 * One product as the agent sees it, with the reasons it misses the shopper's conditions. With a size,
 * availability is that size's availability.
 */
function describe(
  rows: ProductRow[],
  input: SearchProductsInput,
  preferredId: string,
  relevance: number | undefined,
  detail = false,
): ProductInfo {
  const variants = variantsOf(rows);
  const notMatching: string[] = [];
  const wanted = input.size ? normalSize(input.size) : undefined;
  const sized = wanted ? variants.filter((v) => normalSize(v.size) === wanted) : [];
  const chosenVariant =
    sized.find((v) => v.availability === 'in_stock') ??
    sized[0] ??
    variants.find((v) => v.row.externalId === preferredId);
  const row =
    chosenVariant?.row ??
    rows.find((r) => r.externalId === preferredId) ??
    rows.find((r) => r.availability === 'in_stock') ??
    (rows[0] as ProductRow);

  let availability: Availability = chosenVariant?.availability ?? row.availability;
  if (!wanted && variants.length > 1) {
    availability = variants.some((v) => v.availability === 'in_stock') ? 'in_stock' : availability;
  }
  const price = chosenVariant?.price ?? money(row);

  if (input.size) {
    // The size must exist; it must be in stock only when the shopper needs it now. Otherwise the
    // product matches and its availability says when that size comes.
    if (sized.length === 0) notMatching.push(`size ${input.size} is not offered`);
    else if (input.inStock && !sized.some((v) => v.availability === 'in_stock'))
      notMatching.push(`size ${input.size} is not in stock`);
  } else if (input.inStock && availability !== 'in_stock') {
    notMatching.push('not in stock');
  }
  if (input.maxPrice !== undefined && price.amount > input.maxPrice) {
    notMatching.push(`price ${price.amount} ${price.currency} is over ${input.maxPrice}`);
  }

  const attributes = Object.fromEntries(
    Object.entries(row.attributes ?? {}).filter(([k]) => !SIZE_KEY.test(k)),
  );
  const ordered = [...new Map(variants.map((v) => [v.size, v])).values()].sort((a, b) =>
    a.size.localeCompare(b.size, 'cs', { numeric: true }),
  );
  return {
    key: row.groupId ?? row.externalId,
    externalId: row.externalId,
    // Variant rows are named "…, vel. 42": the product is the same in every size.
    name:
      variants.length > 0
        ? row.name.replace(/,?\s*(vel\.|velikost|size)\s*\S+\s*$/i, '')
        : row.name,
    url: chosenVariant?.url ?? row.url,
    ...(row.imageUrl ? { imageUrl: row.imageUrl } : {}),
    price,
    ...(row.originalPrice ? { originalPrice: row.originalPrice } : {}),
    availability,
    ...(row.deliveryDays !== null && availability !== 'in_stock'
      ? { deliveryDays: row.deliveryDays }
      : {}),
    ...(row.availableFrom ? { availableFrom: row.availableFrom } : {}),
    ...(row.brand ? { brand: row.brand } : {}),
    ...(row.categoryPath?.length ? { category: row.categoryPath.join(' > ') } : {}),
    attributes,
    ...(ordered.length
      ? {
          sizes: {
            inStock: ordered.filter((v) => v.availability === 'in_stock').map((v) => v.size),
            notInStock: ordered.filter((v) => v.availability !== 'in_stock').map((v) => v.size),
          },
        }
      : {}),
    ...(notMatching.length ? { notMatching } : {}),
    ...(row.description
      ? { description: detail ? row.description : row.description.slice(0, 1200) }
      : {}),
    ...(relevance !== undefined ? { relevance } : {}),
  };
}
