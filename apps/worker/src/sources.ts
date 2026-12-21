import { checkSourceInput } from '@eshop-chat/connectors';
import { type Database, newId, type SecretBox, schema } from '@eshop-chat/db';

export { parseSchedule } from '@eshop-chat/connectors';

/** Adds a data source with encrypted settings. With a schedule, the first sync is due at once. */
export async function addSource(
  { database, secrets }: { database: Database; secrets: SecretBox },
  site: { tenantId: string; siteId: string },
  input: { connectorId: string; config: unknown; schedule?: string | undefined },
): Promise<string> {
  const source = checkSourceInput(input);
  const id = newId('dataSource');
  await database.withTenant(site.tenantId, (tx) =>
    tx.insert(schema.dataSources).values({
      id,
      tenantId: site.tenantId,
      siteId: site.siteId,
      connectorId: source.connectorId,
      configEncrypted: secrets.encrypt(source.config, id),
      schedule: source.schedule,
      nextSyncAt: source.schedule ? new Date() : null,
    }),
  );
  return id;
}
