/**
 * Track A only (guide v2 §7): Dify ingestion for exactly ONE demo shop.
 * Never a second tenant (Dify licence). Switched off after the A-06 report.
 */
export { groupProducts, productCard } from './cards.ts';
export { DifyKnowledgeClient, type KnowledgeApi } from './dify.ts';
export { withHash } from './doc.ts';
export { htmlToMarkdown, loadPages, pageDoc } from './pages.ts';
export { planSync, syncDataset, waitForIndexing } from './sync.ts';
