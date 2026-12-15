import { parseArgs } from 'node:util';
import { asc, eq, schema } from '@eshop-chat/db';
import { addSource } from '../sources.ts';
import { publicMessage, syncSource } from '../sync.ts';
import { describeSummary, openTools } from './setup.ts';

/** Manages data sources until the dashboard exists (B-12). */
const USAGE = `Usage: pnpm --filter worker source <command> --site <site key>
  list
  add  --connector feed|crawler --config '<JSON>' [--schedule 6h]
  sync --id <source ID> [--confirm-deletions]`;

const { positionals, values } = parseArgs({
  // pnpm passes its own "--" along.
  args: process.argv.slice(2).filter((a) => a !== '--'),
  allowPositionals: true,
  options: {
    site: { type: 'string' },
    connector: { type: 'string' },
    config: { type: 'string' },
    schedule: { type: 'string' },
    id: { type: 'string' },
    'confirm-deletions': { type: 'boolean', default: false },
  },
});

const tools = await openTools();
try {
  const site = values.site && (await tools.database.resolveSite(values.site));
  if (!site) throw new Error(`${values.site ? 'Unknown site key' : 'Missing --site'}\n${USAGE}`);
  switch (positionals[0]) {
    case 'list': {
      const rows = await tools.database.withTenant(site.tenantId, (tx) =>
        tx
          .select()
          .from(schema.dataSources)
          .where(eq(schema.dataSources.siteId, site.siteId))
          .orderBy(asc(schema.dataSources.createdAt)),
      );
      console.table(
        rows.map((r) => ({
          id: r.id,
          connector: r.connectorId,
          schedule: r.schedule,
          lastSync: r.lastSyncAt?.toISOString(),
          status: r.lastStatus,
          message: r.lastMessage,
        })),
      );
      break;
    }
    case 'add': {
      const id = await addSource(tools, site, {
        connectorId: values.connector ?? '',
        config: JSON.parse(values.config ?? '{}'),
        schedule: values.schedule,
      });
      console.log(`Added ${id}`);
      break;
    }
    case 'sync': {
      if (!values.id) throw new Error(`Missing --id\n${USAGE}`);
      const summary = await syncSource(tools, {
        tenantId: site.tenantId,
        sourceId: values.id,
        signal: tools.stop.signal,
        confirmDeletions: values['confirm-deletions'],
      }).catch((error: unknown) => {
        throw new Error(publicMessage(error), { cause: error });
      });
      console.log(summary ? describeSummary(summary) : 'No active source with this ID');
      break;
    }
    default:
      throw new Error(USAGE);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await tools.close();
}
