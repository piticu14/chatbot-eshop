/**
 * Track A constants. Exactly ONE shop (Dify licence, ADR 0003): every URL we upload must be on
 * SITE_URL, so this script cannot be pointed at a second merchant by accident.
 */
export const SITE_URL = 'https://demo-shop.example';
export const SHOP_LANGUAGE = 'cs';

export const DATASETS = {
  products: { name: 'demo-shop products', description: 'Track A: one document per product' },
  pages: { name: 'demo-shop pages', description: 'Track A: one document per policy page' },
} as const;
export type DatasetKind = keyof typeof DATASETS;

export const EMBEDDING = { provider: 'langgenius/voyage/voyage', model: 'voyage-4' } as const;
export const RERANK = { provider: 'langgenius/voyage/voyage', model: 'rerank-2.5-lite' } as const;

/** Never occurs in shop text; Dify splits on it and does not merge the pieces again. */
export const CHUNK_SEPARATOR = '\n\n§§§\n\n';

/** Bump when the card or page format changes: every document is then re-uploaded once. */
export const FORMAT_VERSION = 1;

/** Document metadata fields that hold the sync state in Dify itself. */
export const META = { externalId: 'external_id', contentHash: 'content_hash' } as const;

export interface ProcessRule {
  mode: 'custom';
  rules: {
    pre_processing_rules: { id: 'remove_extra_spaces' | 'remove_urls_emails'; enabled: boolean }[];
    segmentation: { separator: string; max_tokens: number; chunk_overlap: number };
  };
}

/** `remove_urls_emails` must stay off: product links and the shop e-mail are the answer. */
function rule(maxTokens: number, overlap: number): ProcessRule {
  return {
    mode: 'custom',
    rules: {
      pre_processing_rules: [
        { id: 'remove_extra_spaces', enabled: true },
        { id: 'remove_urls_emails', enabled: false },
      ],
      segmentation: { separator: CHUNK_SEPARATOR, max_tokens: maxTokens, chunk_overlap: overlap },
    },
  };
}

/** Product: the whole card is one chunk. Page: one chunk per section. */
export const PROCESS_RULES: Record<DatasetKind, ProcessRule> = {
  products: rule(2000, 0),
  pages: rule(1024, 50),
};

/** Defaults stored on the knowledge base; the A-04 Chatflow node can override them. */
export const RETRIEVAL_MODEL = {
  search_method: 'hybrid_search',
  reranking_enable: true,
  reranking_mode: 'reranking_model',
  reranking_model: {
    reranking_provider_name: RERANK.provider,
    reranking_model_name: RERANK.model,
  },
  top_k: 8,
  score_threshold_enabled: false,
} as const;
