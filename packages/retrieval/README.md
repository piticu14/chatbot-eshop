# @eshop-chat/retrieval (B-06)

Turns catalogue rows into search points and runs tenant-scoped hybrid search in Qdrant. It has no
database access: the worker gives it rows, and the api (B-07) asks it questions. Decisions: ADR 0007.

```ts
import { retrievalFromEnv } from '@eshop-chat/retrieval';

const { index } = retrievalFromEnv(process.env);
await index.ensureCollection();
const hits = await index.search({
  tenantId, siteId,                 // from the verified visitor JWT, never from the request body
  query: 'nepromokavé boty 42',
  type: 'product',                  // or 'page'
  filters: { maxPrice: 2500, inStock: true, category: 'Běžecké boty' },
  limit: 5,                         // 1–8
});
// hits[0]: { productKey, externalId, title, url, price, availability, text, rerankScore? }
```

## How search works

1. The query is embedded (`input_type: query`).
2. Qdrant takes 30 dense and 30 BM25 candidates. Both lists are filtered on `tenant_id` and `site_id`,
   plus `kind` and your filters. They are merged by RRF.
3. Products are grouped by product key, so each product appears once (its best variant). The top 20 go on.
4. With a reranker, candidates below `RERANK_THRESHOLD` (0.45) are dropped.
5. The top `limit` are returned. Results of another tenant or site are dropped once more.

Without well-formed `tenantId` and `siteId`, `search`, `upsertItems` and `removeItems` throw before any
request is made.

## Settings

| Variable | Default | |
|---|---|---|
| `QDRANT_URL`, `QDRANT_API_KEY` | | |
| `QDRANT_COLLECTION` | `eshop_chat` | The embedder ID is appended: `eshop_chat__voyage-4-1024` |
| `VOYAGE_API_KEY` | | Empty outside production: fake embedder (`…__fake-256`), for the demo and tests only |
| `EMBEDDING_MODEL` | `voyage-4` | 1024 dimensions |
| `RERANK_MODEL` | (none) | `.env.example` sets `rerank-2.5-lite`; empty turns reranking off |
| `RERANK_THRESHOLD` | `0.45` | Track A tuning |

Changing the model creates a new collection. Fill it with `pnpm --filter worker index --site … --rebuild`.

## Tests

`pnpm --filter @eshop-chat/retrieval test`. The tests need local Qdrant
(`docker compose -f infra/docker-compose.yml up -d --wait`). They use the fake embedder, and Voyage
responses are replayed from the documented shapes, so nothing paid is called.

Recall on the demo shop with real embeddings: `pnpm demo:sync`, then `pnpm --filter evals retrieval`
(needs `VOYAGE_API_KEY`; costs about a cent).
