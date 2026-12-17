/**
 * Retrieval for Track B (guide v2 §6 B-06): turning catalogue items into index points, embeddings,
 * and tenant-scoped hybrid search in Qdrant. No database access: the worker feeds it rows.
 */
export {
  CHUNK_CHARS,
  chunkPage,
  type IndexItem,
  type PageInput,
  type PagePayload,
  type ProductInput,
  type ProductPayload,
  pageItem,
  productItem,
} from './documents.ts';
export {
  createFakeEmbedder,
  createVoyageEmbedder,
  type Embedder,
  type EmbedInput,
  foldText,
  type VoyageEmbedderOptions,
} from './embedder.ts';
export {
  DEFAULT_COLLECTION,
  type Retrieval,
  type RetrievalEnv,
  retrievalFromEnv,
} from './from-env.ts';
export {
  createVoyageReranker,
  type Reranker,
  type RerankResult,
  type VoyageRerankerOptions,
} from './reranker.ts';
export {
  assertScope,
  createSearchIndex,
  DEFAULT_RERANK_THRESHOLD,
  MAX_RESULTS,
  type PageFilters,
  type PageHit,
  type ProductFilters,
  type ProductHit,
  pointId,
  type Scope,
  type SearchHit,
  type SearchIndex,
  type SearchIndexOptions,
  type SearchRequest,
} from './search-index.ts';
export { createVoyageClient, VOYAGE_API_URL, VoyageError } from './voyage.ts';
