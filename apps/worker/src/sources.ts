import { getConnector } from '@eshop-chat/connectors';
import { type Database, newId, type SecretBox, schema } from '@eshop-chat/db';

const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
const MIN_INTERVAL_MS = 15 * UNITS.m;

/** "30m", "6h" or "1d" in milliseconds. At least 15 minutes, to be polite to the shop's server. */
export function parseSchedule(schedule: string): number {
  const [, amount, unit] = /^([1-9]\d{0,3})([mhd])$/.exec(schedule) ?? [];
  const ms = Number(amount) * UNITS[unit as keyof typeof UNITS];
  if (!(ms >= MIN_INTERVAL_MS))
    throw new Error('The schedule must look like 30m, 6h or 1d (min. 15m)');
  return ms;
}

/** Adds a data source with encrypted settings. With a schedule, the first sync is due at once. */
export async function addSource(
  { database, secrets }: { database: Database; secrets: SecretBox },
  site: { tenantId: string; siteId: string },
  source: { connectorId: string; config: unknown; schedule?: string | undefined },
): Promise<string> {
  const connector = getConnector(source.connectorId);
  if (!connector?.syncCatalog && !connector?.syncContent) {
    throw new Error(`"${source.connectorId}" is not a source that can be synced`);
  }
  const parsed = connector.manifest.configSchema.safeParse(source.config);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (i) => `${i.path.join('.') || 'config'}: ${i.message}`,
    );
    throw new Error(`Invalid settings: ${problems.join('; ')}`);
  }
  if (source.schedule) parseSchedule(source.schedule);
  const id = newId('dataSource');
  await database.withTenant(site.tenantId, (tx) =>
    tx.insert(schema.dataSources).values({
      id,
      tenantId: site.tenantId,
      siteId: site.siteId,
      connectorId: source.connectorId,
      configEncrypted: secrets.encrypt(parsed.data, id),
      schedule: source.schedule ?? null,
      nextSyncAt: source.schedule ? new Date() : null,
    }),
  );
  return id;
}
