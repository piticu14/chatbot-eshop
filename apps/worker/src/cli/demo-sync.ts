import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { and, eq, schema } from '@eshop-chat/db';
import { indexSite } from '../indexing.ts';
import { addSource } from '../sources.ts';
import { syncSource } from '../sync.ts';
import { describeIndexSummary, describeSummary, openTools } from './setup.ts';

/**
 * `pnpm demo:sync`: loads the demo shop's feed and pages through the same code as a real shop, then
 * updates its search index (B-06).
 */
const SHOP = 'http://127.0.0.1:5173';
const SITE_KEY = 'pk_live_demo_local';
const SOURCES = [
  {
    label: 'Products',
    connectorId: 'feed',
    config: { url: `${SHOP}/feed.xml`, format: 'heureka' },
  },
  {
    label: 'Pages',
    connectorId: 'crawler',
    config: { siteUrl: SHOP, include: ['/*'], exclude: ['/', '/p/*'] },
  },
] as const;

const isUp = () =>
  fetch(`${SHOP}/feed.xml`).then(
    (r) => r.ok,
    () => false,
  );
// Uses the running demo, or starts the demo shop just for this command.
const server = (await isUp())
  ? undefined
  : spawn(
      process.execPath,
      [fileURLToPath(new URL('../../../widget/demo/server.ts', import.meta.url))],
      {
        stdio: ['ignore', 'ignore', 'inherit'],
      },
    );
const tools = await openTools([new URL(SHOP).host]);
try {
  for (let i = 0; !(await isUp()); i++) {
    if (i > 50) throw new Error('The demo shop does not start (is port 5173 in use?)');
    await sleep(100);
  }
  const site = await tools.database.resolveSite(SITE_KEY);
  if (!site) throw new Error('No demo shop in the database: run pnpm --filter @eshop-chat/db seed');
  for (const { label, connectorId, config } of SOURCES) {
    const [existing] = await tools.database.withTenant(site.tenantId, (tx) =>
      tx
        .select({ id: schema.dataSources.id })
        .from(schema.dataSources)
        .where(
          and(
            eq(schema.dataSources.siteId, site.siteId),
            eq(schema.dataSources.connectorId, connectorId),
          ),
        ),
    );
    const sourceId = existing?.id ?? (await addSource(tools, site, { connectorId, config }));
    const summary = await syncSource(
      // Our own server: no need to wait a second between pages.
      { ...tools, waitForHost: async () => {} },
      { tenantId: site.tenantId, sourceId, signal: tools.stop.signal },
    );
    console.log(`${label}: ${summary ? describeSummary(summary) : 'the demo shop is not active'}`);
  }
  const { index, fake } = tools.retrieval();
  await index.ensureCollection();
  const indexed = await indexSite(
    { database: tools.database, index },
    { tenantId: site.tenantId, siteId: site.siteId, signal: tools.stop.signal },
  );
  console.log(
    `Search index${fake ? ' (fake embedder: VOYAGE_API_KEY is empty)' : ''}: ${describeIndexSummary(indexed)}`,
  );
} finally {
  await tools.close();
  server?.kill();
}
