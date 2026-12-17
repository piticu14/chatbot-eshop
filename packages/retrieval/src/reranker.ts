import { createVoyageClient, type VoyageClientOptions, VoyageError } from './voyage.ts';

export interface RerankResult {
  /** Position in the `documents` passed in. */
  index: number;
  /** 0–1, higher is more relevant. */
  score: number;
}

/** Orders candidates by relevance to the query. Returns every document, best first. */
export interface Reranker {
  readonly id: string;
  rerank(query: string, documents: string[], signal?: AbortSignal): Promise<RerankResult[]>;
}

export interface VoyageRerankerOptions extends VoyageClientOptions {
  /** Default `rerank-2.5-lite`, as in Track A. */
  model?: string;
}

export function createVoyageReranker(options: VoyageRerankerOptions): Reranker {
  const post = createVoyageClient(options);
  const model = options.model ?? 'rerank-2.5-lite';
  return {
    id: model,
    async rerank(query, documents, signal) {
      if (documents.length === 0) return [];
      const response = await post<{ data?: { index?: unknown; relevance_score?: unknown }[] }>(
        '/rerank',
        { query, documents, model },
        signal,
      );
      const results: RerankResult[] = [];
      for (const item of response.data ?? []) {
        if (
          typeof item.index !== 'number' ||
          typeof item.relevance_score !== 'number' ||
          item.index < 0 ||
          item.index >= documents.length
        ) {
          throw new VoyageError('Voyage /rerank: unexpected response');
        }
        results.push({ index: item.index, score: item.relevance_score });
      }
      return results.sort((a, b) => b.score - a.score);
    },
  };
}
