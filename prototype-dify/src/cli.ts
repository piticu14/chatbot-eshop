import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { type FeedIssue, parseHeurekaFeed } from '@eshop-chat/connectors';
import type { CanonicalProduct } from '@eshop-chat/contracts';
import { groupProducts, productCard } from './cards.ts';
import { type DatasetKind, PROCESS_RULES, SHOP_LANGUAGE } from './config.ts';
import { DifyKnowledgeClient } from './dify.ts';
import { type HashedDoc, withHash } from './doc.ts';
import { loadPages } from './pages.ts';
import { syncDataset, waitForIndexing } from './sync.ts';

/**
 * pnpm --filter prototype-dify ingest [--feed <feed.xml>] [--pages <pages.json>]
 *   [--only products|pages] [--dry-run] [--allow-mass-delete] [--no-wait]
 * Track A only: the single demo shop into the local Dify (guide A-03).
 */
const FIXTURES = fileURLToPath(new URL('../../evals/fixtures/demo-shop/', import.meta.url));

const { values: args } = parseArgs({
  options: {
    feed: { type: 'string', default: `${FIXTURES}feed.xml` },
    pages: { type: 'string', default: `${FIXTURES}pages.json` },
    only: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    'allow-mass-delete': { type: 'boolean', default: false },
    'no-wait': { type: 'boolean', default: false },
  },
});

async function loadProducts(path: string): Promise<HashedDoc[]> {
  const products: CanonicalProduct[] = [];
  const issues: FeedIssue[] = [];
  // A FeedParseError propagates: nothing is synced, so nothing is deleted because of a bad feed.
  for await (const p of parseHeurekaFeed(createReadStream(path), {
    language: SHOP_LANGUAGE,
    updatedAt: new Date().toISOString(),
    onIssue: (i) => issues.push(i),
  })) {
    products.push(p);
  }
  for (const i of issues)
    console.warn(`feed: skipped item ${i.itemId ?? i.position}: ${i.message}`);
  const groups = groupProducts(products);
  console.log(`feed: ${products.length} items → ${groups.length} products`);
  return groups.map((g) => withHash(productCard(g), PROCESS_RULES.products));
}

async function main(): Promise<void> {
  const kinds: DatasetKind[] =
    args.only === 'products' || args.only === 'pages' ? [args.only] : ['products', 'pages'];
  if (args.only !== undefined && kinds.length !== 1)
    throw new Error('--only must be products or pages');

  const baseUrl = process.env.DIFY_API_URL;
  const apiKey = process.env.DIFY_DATASET_API_KEY;
  if (!baseUrl || !apiKey) {
    throw new Error(
      'Set DIFY_API_URL and DIFY_DATASET_API_KEY in prototype-dify/.env (see .env.example)',
    );
  }
  const api = new DifyKnowledgeClient(baseUrl, apiKey);

  // Read and validate every source before touching Dify.
  const desired: Partial<Record<DatasetKind, HashedDoc[]>> = {};
  if (kinds.includes('products')) desired.products = await loadProducts(args.feed);
  if (kinds.includes('pages')) {
    desired.pages = (await loadPages(args.pages)).map((d) => withHash(d, PROCESS_RULES.pages));
    console.log(`pages: ${desired.pages.length}`);
  }

  let failed = 0;
  for (const kind of kinds) {
    const result = await syncDataset(api, kind, desired[kind] ?? [], {
      dryRun: args['dry-run'],
      allowMassDelete: args['allow-mass-delete'],
      log: (l) => console.log(l),
    });
    if (args['dry-run'] || args['no-wait'] || !result.datasetId || !result.batches.length) continue;
    console.log(`${kind}: waiting for indexing of ${result.batches.length} documents…`);
    const errors = await waitForIndexing(api, result.datasetId, result.batches);
    for (const e of errors) console.error(`${kind}: document ${e.id} not indexed: ${e.error}`);
    failed += errors.length;
  }
  if (failed) {
    console.error(`${failed} document(s) failed to index; the next run retries them`);
    process.exitCode = 1;
  } else console.log('done');
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
