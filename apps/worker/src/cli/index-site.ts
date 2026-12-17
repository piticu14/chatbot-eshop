import { parseArgs } from 'node:util';
import { resetIndexState } from '@eshop-chat/db';
import { indexSite } from '../indexing.ts';
import { describeIndexSummary, openTools } from './setup.ts';

/**
 * Brings one site's search index up to date now, instead of waiting for the worker's next scan.
 * `--rebuild` queues every item again first (after changing the embedding model or collection).
 */
const USAGE = 'Usage: pnpm --filter worker index --site <site key> [--rebuild]';

const { values } = parseArgs({
  // pnpm passes its own "--" along.
  args: process.argv.slice(2).filter((a) => a !== '--'),
  options: {
    site: { type: 'string' },
    rebuild: { type: 'boolean', default: false },
  },
});

const tools = await openTools();
try {
  const site = values.site && (await tools.database.resolveSite(values.site));
  if (!site) throw new Error(`${values.site ? 'Unknown site key' : 'Missing --site'}\n${USAGE}`);
  const { index, fake, reranking } = tools.retrieval();
  await index.ensureCollection();
  console.log(
    `Collection ${index.collection}${fake ? ' (fake embedder: VOYAGE_API_KEY is empty)' : ''}${reranking ? ', reranking on' : ''}`,
  );
  if (values.rebuild) {
    const queued = await tools.database.withTenant(site.tenantId, (tx) =>
      resetIndexState(tx, site.siteId),
    );
    console.log(`Queued ${queued} items again`);
  }
  const summary = await indexSite(
    { database: tools.database, index },
    { tenantId: site.tenantId, siteId: site.siteId, signal: tools.stop.signal },
  );
  console.log(`Search index: ${describeIndexSummary(summary)}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await tools.close();
}
