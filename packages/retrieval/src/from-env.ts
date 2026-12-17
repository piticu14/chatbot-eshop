import { createFakeEmbedder, createVoyageEmbedder } from './embedder.ts';
import { createVoyageReranker } from './reranker.ts';
import { createSearchIndex, DEFAULT_RERANK_THRESHOLD, type SearchIndex } from './search-index.ts';

/**
 * Builds the search index from environment variables (guide §11.4), the same way in the api, the
 * worker and the evaluation scripts.
 *
 * Without `VOYAGE_API_KEY` outside production, the fake embedder is used: the demo and tests run
 * without paid keys, and the collection name says `fake`, so fake and real vectors never mix.
 */
export interface RetrievalEnv {
  NODE_ENV?: string | undefined;
  QDRANT_URL?: string | undefined;
  QDRANT_API_KEY?: string | undefined;
  QDRANT_COLLECTION?: string | undefined;
  VOYAGE_API_KEY?: string | undefined;
  EMBEDDING_MODEL?: string | undefined;
  /** Empty: no reranking. */
  RERANK_MODEL?: string | undefined;
  RERANK_THRESHOLD?: string | undefined;
}

export interface Retrieval {
  index: SearchIndex;
  /** True when the fake embedder is in use: fine for the demo, meaningless for quality. */
  fake: boolean;
  reranking: boolean;
}

export const DEFAULT_COLLECTION = 'eshop_chat';

export function retrievalFromEnv(env: RetrievalEnv): Retrieval {
  const url = env.QDRANT_URL;
  if (!url) throw new Error('QDRANT_URL is required (see .env.example)');
  const collection = env.QDRANT_COLLECTION || DEFAULT_COLLECTION;
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(collection)) {
    throw new Error('QDRANT_COLLECTION may contain letters, digits, "_" and "-" only');
  }
  const threshold =
    env.RERANK_THRESHOLD === undefined || env.RERANK_THRESHOLD === ''
      ? DEFAULT_RERANK_THRESHOLD
      : Number(env.RERANK_THRESHOLD);
  if (!(threshold >= 0 && threshold <= 1)) {
    throw new Error('RERANK_THRESHOLD must be a number from 0 to 1');
  }

  const apiKey = env.VOYAGE_API_KEY ?? '';
  if (!apiKey && env.NODE_ENV === 'production') {
    throw new Error('VOYAGE_API_KEY is required in production');
  }
  const fake = !apiKey;
  const embedder = fake
    ? createFakeEmbedder()
    : createVoyageEmbedder({ apiKey, model: env.EMBEDDING_MODEL || 'voyage-4' });
  const reranker =
    !fake && env.RERANK_MODEL
      ? createVoyageReranker({ apiKey, model: env.RERANK_MODEL })
      : undefined;

  return {
    index: createSearchIndex({
      url,
      ...(env.QDRANT_API_KEY ? { apiKey: env.QDRANT_API_KEY } : {}),
      collection,
      embedder,
      ...(reranker ? { reranker } : {}),
      rerankThreshold: threshold,
    }),
    fake,
    reranking: reranker !== undefined,
  };
}
