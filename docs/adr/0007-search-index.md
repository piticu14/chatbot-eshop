# 0007 Search index

- Status: Accepted
- Date: 2026-12-17
- Decisions: guide v2 §6 B-06 (no open §2 decision)

## Context

B-06 turns the synced catalogue (B-05) into a search index the agent (B-07) can query. Products must be
found by meaning, and by codes, brands and sizes ("RB-TRXW", "vel. 42"). Shops are Czech and Slovak,
not English. All shops share the infrastructure, and a search must never return another shop's data
(ADR 0005). Track A reached 99 % recall@5 with hybrid search, `rerank-2.5-lite` and a 0.45 threshold.

## Decision

1. **One Qdrant collection for all shops.** Every point has `tenant_id` (a payload index with
   `is_tenant: true`, so Qdrant stores each tenant's points together) and `site_id`.
   - `packages/retrieval` is the only code that talks to Qdrant.
   - Every search, write and delete there checks that `tenantId` and `siteId` are well-formed IDs, then
     filters on both. The filter is set at the top level and inside each sub-query (prefetch).
   - Results are checked against the requested tenant once more before they are returned.
2. **Dense vectors:** Voyage `voyage-4`, 1024 dimensions, `input_type` `document` or `query`. They are
   behind an `Embedder` interface, called with plain `fetch` (no SDK).
   - The collection name is the base name plus the embedder's ID (`eshop_chat__voyage-4-1024`), so
     vectors of two models never share a collection.
   - Without `VOYAGE_API_KEY`, outside production only, a deterministic fake embedder runs, in its own
     `…__fake-256` collection. This lets the demo and tests run without paid keys.
3. **Keyword (sparse) vectors:** Qdrant's own BM25 (`qdrant/bm25`, computed by the server) with
   `stemmer: none`, an empty stopword list, lowercase and ASCII folding ("bezecke" finds "Běžecké").
   The legacy `"language": "none"` setting is deprecated in the client schema, so it is not used.
4. **Points:**
   - **Products:** one point per catalogue row, so a size or colour variant keeps its own price and
     stock for filtering. The indexed text includes the shop's codes (SKU, feed item ID, group ID),
     because many feeds have no SKU.
   - **Pages:** split at their headings into chunks of about 1,000 characters, each starting with the
     page title and heading path.
5. **Search** (`index.search({ tenantId, siteId, query, type, filters })`):
   - 30 dense and 30 keyword candidates are merged by RRF.
   - Products are grouped by product key (`groupId ?? externalId`), one hit per product. Grouped in our code from the merged list, not with Qdrant's `query/groups`: in Qdrant 1.20 that API scored products from neither list at the top rank (found by a flaky CI test, 2026-12-21).
   - The top 20 go to the optional `rerank-2.5-lite` reranker, which drops candidates below 0.45.
   - The top 5 (at most 8) are returned.
   - Filters: price range, in stock, category (any level of the path), page kinds, language.
6. **Indexing follows `indexed_at`.** B-05 sets it to NULL on every change or deletion.
   - The worker's once-a-minute scan calls `list_unindexed_sites()`, a SECURITY DEFINER function that
     returns IDs only, and queues one `index` job per site.
   - The job writes changed items, removes deleted ones, then marks rows as indexed. A row that changed
     again meanwhile stays NULL and is indexed again.

## Alternatives considered

- **BGE-M3 sparse vectors through TEI:** a second model server (about 2 GB) only for keyword matching.
  Qdrant's BM25 does the same job inside the existing container.
- **Our own BM25 tokenizer in TypeScript:** more code to maintain, and the query side would need the same
  code everywhere.
- **One point per product group:** fewer points, but the price and stock filters would no longer apply
  to the variant the shopper wants. Grouping at query time gives one hit per product and keeps them.
- **A collection per tenant:** Qdrant recommends against many collections; payload partitioning with
  `is_tenant` is its multitenancy pattern.
- **pgvector:** the stack doc's alternative. It has no built-in BM25 hybrid, and Qdrant was already
  chosen in ADR 0002.
- **Indexing in the sync job itself:** a sync would fail when Voyage is down, and push API writes would
  need their own path. A separate queue driven by `indexed_at` covers both.

## Consequences

- An item reaches the index within about a minute of a sync or push.
  `pnpm --filter worker index --site …` runs indexing at once.
- Changing the embedding model creates a new collection. Then run `index --rebuild` for each site.
  B-12 can automate this.
- BM25 term statistics (IDF) are computed over the whole collection, so other shops' wording slightly
  affects keyword scores. No content crosses tenants; Qdrant's per-tenant statistics can be adopted if
  scores need it.
- `size` from guide B-07 `search_products` is not a payload index: sizes are free-text attributes. B-07
  checks them on the product (`get_product`).
- Reranking adds one Voyage call per search. `RERANK_MODEL=` (empty) turns it off.
