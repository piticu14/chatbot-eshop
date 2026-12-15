/**
 * Track A only (guide v2 §7): Dify ingestion for exactly ONE demo shop.
 * Never a second tenant (Dify licence). Finished, kept functional (ADR 0003).
 */
export { groupProducts, productCard } from './cards.ts';
export { DifyKnowledgeClient, type KnowledgeApi } from './dify.ts';
export { withHash } from './doc.ts';
export { htmlToMarkdown, loadPages, pageDoc } from './pages.ts';
export { planSync, syncDataset, waitForIndexing } from './sync.ts';
