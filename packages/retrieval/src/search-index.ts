import { createHash } from 'node:crypto';
import type { Availability, CanonicalPage } from '@eshop-chat/contracts';
import { inObservation, setBodies, setMetadata } from '@eshop-chat/observability';
import { QdrantClient } from '@qdrant/js-client-rest';
import type { IndexItem, PagePayload, ProductPayload } from './documents.ts';
import type { Embedder } from './embedder.ts';
import type { Reranker } from './reranker.ts';

type PageKind = CanonicalPage['kind'];

/**
 * One Qdrant collection for all shops (guide §6 B-06, ADR 0005). Every point carries `tenant_id` and
 * `site_id`; every read and delete is built here and always filters on both. Nothing outside this
 * file talks to Qdrant.
 */

/** Keyword matching from Qdrant itself (BM25). Stemming and stopwords off: shops are not English. */
const BM25 = {
  model: 'qdrant/bm25',
  options: {
    stemmer: { type: 'none' },
    stopwords: { languages: [], custom: [] },
    lowercase: true,
    ascii_folding: true,
  },
} as const;

const DENSE = 'dense';
const SPARSE = 'sparse';
const PREFETCH = 30;
const CANDIDATES = 20;
export const MAX_RESULTS = 8;
/** Rerank score below which a candidate is dropped (Track A tuning, prototype-dify/CHATFLOW.md). */
export const DEFAULT_RERANK_THRESHOLD = 0.45;

const PAYLOAD_INDEXES: [string, string | object][] = [
  // Stored per tenant, so a search only touches that tenant's data (Qdrant multitenancy guide).
  ['tenant_id', { type: 'keyword', is_tenant: true }],
  ['site_id', 'keyword'],
  ['kind', 'keyword'],
  ['item_id', 'keyword'],
  ['chunk', 'integer'],
  ['product_key', 'keyword'],
  ['availability', 'keyword'],
  ['price_amount', 'float'],
  ['category_path', 'keyword'],
  ['page_kind', 'keyword'],
  ['language', 'keyword'],
];

export interface SearchIndexOptions {
  url: string;
  apiKey?: string;
  /** Base name; the embedder ID is appended (`eshop_chat__voyage-4-1024`). */
  collection: string;
  embedder: Embedder;
  reranker?: Reranker;
  rerankThreshold?: number;
  /** For tests. */
  client?: QdrantClient;
}

export interface Scope {
  tenantId: string;
  siteId: string;
}

export interface ProductFilters {
  maxPrice?: number;
  minPrice?: number;
  /** Only variants in stock. */
  inStock?: boolean;
  /** Matches any level of the category path, e.g. "Běžecké boty". */
  category?: string;
}

export interface PageFilters {
  pageKinds?: PageKind[];
}

interface SearchBase extends Scope {
  query: string;
  /** 1–8, default 5. */
  limit?: number;
  language?: string;
  signal?: AbortSignal;
}

export type SearchRequest =
  | (SearchBase & { type: 'product'; filters?: ProductFilters })
  | (SearchBase & { type: 'page'; filters?: PageFilters });

interface HitBase {
  itemId: string;
  externalId: string;
  url: string;
  title: string;
  /** The indexed text (product description or page chunk). */
  text: string;
  /** RRF score: only for ordering. */
  fusionScore: number;
  /** 0–1 relevance when a reranker ran: use it for confidence. */
  rerankScore?: number;
}

export interface ProductHit extends HitBase {
  type: 'product';
  productKey: string;
  availability: Availability;
  price: { amount: number; currency: string };
}

export interface PageHit extends HitBase {
  type: 'page';
  pageKind: PageKind;
}

export type SearchHit = ProductHit | PageHit;

export interface SearchIndex {
  readonly collection: string;
  /** Creates the collection and its payload indexes if missing. Returns true if it was created. */
  ensureCollection(): Promise<boolean>;
  /** Replaces the items' points (same IDs are overwritten; leftover chunks removed). */
  upsertItems(scope: Scope, items: IndexItem[], signal?: AbortSignal): Promise<void>;
  /** Removes all points of these items. */
  removeItems(scope: Scope, itemIds: string[]): Promise<void>;
  /** Removes every point of one site: a deleted shop (ADR 0014). */
  removeSite(scope: Scope): Promise<void>;
  search(request: SearchRequest & { type: 'product' }): Promise<ProductHit[]>;
  search(request: SearchRequest & { type: 'page' }): Promise<PageHit[]>;
  search(request: SearchRequest): Promise<SearchHit[]>;
  /** Removes the whole collection. Tests only. */
  dropCollection(): Promise<void>;
}

/** Same format as `@eshop-chat/db` tenant IDs. Repeated here so retrieval does not need the database. */
const TENANT_ID = /^ten_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const SITE_ID = /^site_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** Throws unless both IDs are present and well-formed. Called before every Qdrant request. */
export function assertScope(scope: Partial<Scope> | undefined): asserts scope is Scope {
  if (typeof scope?.tenantId !== 'string' || !TENANT_ID.test(scope.tenantId)) {
    throw new Error('Search index: a valid tenantId is required');
  }
  if (typeof scope.siteId !== 'string' || !SITE_ID.test(scope.siteId)) {
    throw new Error('Search index: a valid siteId is required');
  }
}

const scopeConditions = (scope: Scope) => [
  { key: 'tenant_id', match: { value: scope.tenantId } },
  { key: 'site_id', match: { value: scope.siteId } },
];

export function createSearchIndex(options: SearchIndexOptions): SearchIndex {
  const { embedder, reranker } = options;
  const collection = `${options.collection}__${embedder.id}`;
  const client =
    options.client ??
    new QdrantClient({
      url: options.url,
      ...(options.apiKey ? { apiKey: options.apiKey } : {}),
      checkCompatibility: false,
    });
  const threshold = options.rerankThreshold ?? DEFAULT_RERANK_THRESHOLD;

  /** One `retriever` observation per search (B-11); the query only in sampled traces, redacted. */
  async function search(request: SearchRequest): Promise<SearchHit[]> {
    assertScope(request);
    return inObservation('search', 'retriever', async (span) => {
      const hits = await runSearch(request);
      setMetadata(span, {
        type: request.type,
        results: hits.length,
        reranked: !!reranker,
        filtered: Object.keys(request.filters ?? {}).length > 0,
      });
      setBodies(span, {
        input: { query: request.query, filters: request.filters ?? {} },
        output: hits.map((h) => (h.type === 'product' ? h.productKey : h.url)),
      });
      return hits;
    });
  }

  async function runSearch(request: SearchRequest): Promise<SearchHit[]> {
    const limit = Math.max(1, Math.min(request.limit ?? 5, MAX_RESULTS));
    const query = request.query.trim().slice(0, 2000);
    if (!query) return [];
    const [vector] = await embedder.embed([query], 'query', request.signal);
    if (!vector) throw new Error('Search index: the embedder returned no vector');

    const filter = { must: [...scopeConditions(request), ...filterConditions(request)] };
    // The filter goes into each prefetch as well: then each side fills its 30 from this shop only.
    const prefetch = [
      { query: vector, using: DENSE, limit: PREFETCH, filter },
      { query: { text: query, ...BM25 }, using: SPARSE, limit: PREFETCH, filter },
    ];
    const common = {
      prefetch,
      query: { rrf: {} },
      filter,
      with_payload: true,
    } as const;

    let candidates: { score: number; payload: Record<string, unknown> }[];
    if (request.type === 'product') {
      // Variants share a product key; one hit per product, the best-matching variant. Grouped here,
      // not with Qdrant's query/groups: there (v1.20) RRF over prefetches scored products that are
      // in neither list at the top rank, so unrelated products pushed out exact code matches.
      const result = await client.query(collection, {
        ...common,
        limit: prefetch.length * PREFETCH,
      } as never);
      candidates = bestPerProduct(result.points.map(toCandidate)).slice(0, CANDIDATES);
    } else {
      const result = await client.query(collection, { ...common, limit: CANDIDATES } as never);
      candidates = result.points.map(toCandidate);
    }
    // Defence in depth: a point of another shop must never leave this function.
    candidates = candidates.filter(
      (c) => c.payload.tenant_id === request.tenantId && c.payload.site_id === request.siteId,
    );

    let ranked: { candidate: (typeof candidates)[number]; rerankScore?: number }[] = candidates.map(
      (candidate) => ({ candidate }),
    );
    if (reranker && candidates.length > 0) {
      const scores = await reranker.rerank(
        query,
        candidates.map((c) => String(c.payload.text ?? '')),
        request.signal,
      );
      ranked = scores
        .filter((s) => s.score >= threshold)
        .flatMap((s) => {
          const candidate = candidates[s.index];
          return candidate ? [{ candidate, rerankScore: s.score }] : [];
        });
    }
    return ranked
      .slice(0, limit)
      .map(({ candidate, rerankScore }) => toHit(candidate, rerankScore));
  }

  return {
    collection,

    async ensureCollection() {
      const { exists } = await client.collectionExists(collection);
      if (exists) {
        const info = await client.getCollection(collection);
        const vectors = info.config.params.vectors as Record<string, { size?: number }> | undefined;
        if (vectors?.[DENSE]?.size !== embedder.dimensions) {
          throw new Error(
            `Collection ${collection} has another vector size than ${embedder.dimensions}`,
          );
        }
        return false;
      }
      await client.createCollection(collection, {
        vectors: { [DENSE]: { size: embedder.dimensions, distance: 'Cosine' } },
        sparse_vectors: { [SPARSE]: { modifier: 'idf' } },
      });
      // Payload indexes must exist before data arrives (Qdrant indexing docs).
      for (const [field_name, field_schema] of PAYLOAD_INDEXES) {
        await client.createPayloadIndex(collection, {
          field_name,
          field_schema: field_schema as never,
          wait: true,
        });
      }
      return true;
    },

    async upsertItems(scope, items, signal) {
      assertScope(scope);
      if (items.length === 0) return;
      const texts = items.flatMap((i) => i.chunks);
      const vectors = await embedder.embed(texts, 'document', signal);
      if (vectors.length !== texts.length) throw new Error('Search index: vector count mismatch');

      let n = 0;
      const points = items.flatMap((item) =>
        item.chunks.map((text, chunk) => ({
          id: pointId(scope.tenantId, item.itemId, chunk),
          vector: { [DENSE]: vectors[n++] as number[], [SPARSE]: { text, ...BM25 } },
          payload: {
            ...(item.payload as ProductPayload | PagePayload),
            tenant_id: scope.tenantId,
            site_id: scope.siteId,
            kind: item.type,
            item_id: item.itemId,
            chunk,
            text,
          },
        })),
      );
      for (let i = 0; i < points.length; i += 256) {
        await client.upsert(collection, { wait: true, points: points.slice(i, i + 256) as never });
      }
      // A page that shrank leaves chunks behind: remove those past its new end.
      await client.delete(collection, {
        wait: true,
        filter: {
          must: scopeConditions(scope),
          should: items.map((item) => ({
            must: [
              { key: 'item_id', match: { value: item.itemId } },
              { key: 'chunk', range: { gte: item.chunks.length } },
            ],
          })),
        },
      });
    },

    async removeItems(scope, itemIds) {
      assertScope(scope);
      if (itemIds.length === 0) return;
      await client.delete(collection, {
        wait: true,
        filter: {
          must: [...scopeConditions(scope), { key: 'item_id', match: { any: itemIds } }],
        },
      });
    },

    async removeSite(scope) {
      assertScope(scope);
      await client.delete(collection, { wait: true, filter: { must: scopeConditions(scope) } });
    },

    search: search as SearchIndex['search'],

    async dropCollection() {
      await client.deleteCollection(collection);
    },
  };
}

function filterConditions(request: SearchRequest): object[] {
  const out: object[] = [{ key: 'kind', match: { value: request.type } }];
  if (request.language) out.push({ key: 'language', match: { value: request.language } });
  if (request.type === 'product') {
    const f = request.filters ?? {};
    if (f.inStock) out.push({ key: 'availability', match: { value: 'in_stock' } });
    if (f.maxPrice !== undefined || f.minPrice !== undefined) {
      out.push({
        key: 'price_amount',
        range: {
          ...(f.maxPrice !== undefined ? { lte: f.maxPrice } : {}),
          ...(f.minPrice !== undefined ? { gte: f.minPrice } : {}),
        },
      });
    }
    if (f.category) out.push({ key: 'category_path', match: { value: f.category } });
  } else if (request.filters?.pageKinds?.length) {
    out.push({ key: 'page_kind', match: { any: request.filters.pageKinds } });
  }
  return out;
}

function toCandidate(point: { score: number; payload?: Record<string, unknown> | null }) {
  return { score: point.score, payload: point.payload ?? {} };
}

/** Keeps the first (best-ranked) point of each product key, in rank order. */
function bestPerProduct<T extends { payload: Record<string, unknown> }>(points: T[]): T[] {
  const seen = new Set<unknown>();
  return points.filter((p) => {
    const key = p.payload.product_key;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function toHit(
  c: { score: number; payload: Record<string, unknown> },
  rerankScore: number | undefined,
): SearchHit {
  const p = c.payload;
  const base = {
    itemId: String(p.item_id),
    externalId: String(p.external_id),
    url: String(p.url),
    title: String(p.title),
    text: String(p.text ?? ''),
    fusionScore: c.score,
    ...(rerankScore !== undefined ? { rerankScore } : {}),
  };
  if (p.kind === 'product') {
    return {
      ...base,
      type: 'product',
      productKey: String(p.product_key),
      availability: p.availability as Availability,
      price: { amount: Number(p.price_amount), currency: String(p.price_currency) },
    };
  }
  return { ...base, type: 'page', pageKind: p.page_kind as PageKind };
}

/** Stable UUID per (tenant, item, chunk): indexing again overwrites instead of duplicating. */
export function pointId(tenantId: string, itemId: string, chunk: number): string {
  const h = createHash('sha256').update(`${tenantId}\u0000${itemId}\u0000${chunk}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((Number.parseInt(h.slice(16, 17), 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
