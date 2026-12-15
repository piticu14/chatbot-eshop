import {
  type Connector,
  FeedParseError,
  FetchError,
  getConnector,
  type SafeFetch,
  SourceError,
  type SyncContext,
  type SyncResult,
} from '@eshop-chat/connectors';
import type { CanonicalPage, CanonicalProduct } from '@eshop-chat/contracts';
import {
  and,
  type Database,
  deleteItems,
  eq,
  type ItemKind,
  type ItemOwner,
  listSourceItems,
  type SecretBox,
  savePages,
  saveProducts,
  schema,
} from '@eshop-chat/db';
import { logError } from './log.ts';
import { parseSchedule } from './sources.ts';

export interface SyncDependencies {
  database: Database;
  secrets: SecretBox;
  fetch: SafeFetch;
  waitForHost: SyncContext<unknown>['waitForHost'];
}

export interface SyncRequest {
  tenantId: string;
  sourceId: string;
  signal: AbortSignal;
  /** Deletes even if over half of the items are missing. Only after a person has checked. */
  confirmDeletions?: boolean;
  /** False while a retry will follow; the next scheduled sync is planned only at the end. */
  isLastAttempt?: boolean;
}

export interface SyncSummary {
  status: 'ok' | 'unchanged' | 'held';
  added: number;
  changed: number;
  unchanged: number;
  deleted: number;
  /** Missing items that were kept because they are over half of the source. */
  held: number;
  /** Items the adapter could not read. Stored ones are kept. */
  skipped: number;
}

const BATCH_SIZE = 200;
const { dataSources, sites, tenants } = schema;

/** Syncs one source and records the outcome. Undefined: the source or its shop is no longer active. */
export async function syncSource(
  deps: SyncDependencies,
  request: SyncRequest,
): Promise<SyncSummary | undefined> {
  const { database } = deps;
  const { tenantId, sourceId, signal } = request;
  const source = await loadSource(database, tenantId, sourceId);
  if (!source) return undefined;

  const finish = (values: Partial<typeof dataSources.$inferInsert>, isLast: boolean) => {
    const now = Date.now();
    const next = source.schedule ? new Date(now + parseSchedule(source.schedule)) : null;
    return database.withTenant(tenantId, (tx) =>
      tx
        .update(dataSources)
        .set({ ...values, lastSyncAt: new Date(now), ...(isLast ? { nextSyncAt: next } : {}) })
        .where(eq(dataSources.id, sourceId)),
    );
  };

  try {
    const { summary, nextState } = await run(deps, request, source);
    await finish(
      {
        lastStatus: summary.status,
        lastMessage:
          summary.status === 'held'
            ? `${summary.held} items are missing, over half of this source. They were kept; please check the source.`
            : null,
        // After a hold, the next sync must look at the whole source again.
        ...(summary.status === 'unchanged' ? {} : { syncState: nextState ?? null }),
      },
      true,
    );
    return summary;
  } catch (error) {
    // Stopped by a shutdown: not the source's fault, so it stays due.
    if (signal.aborted) throw error;
    await finish(
      { lastStatus: 'failed', lastMessage: publicMessage(error) },
      request.isLastAttempt ?? true,
    ).catch((e: unknown) => logError(`Saving the failure of ${sourceId}`, e));
    throw error;
  }
}

/** Only messages written for merchants. Others can contain shop data or internals. */
export function publicMessage(error: unknown): string {
  const isPublic =
    error instanceof SourceError || error instanceof FetchError || error instanceof FeedParseError;
  return isPublic ? error.message.slice(0, 500) : 'The sync failed because of an internal error';
}

type Source = NonNullable<Awaited<ReturnType<typeof loadSource>>>;

async function loadSource(database: Database, tenantId: string, sourceId: string) {
  const [row] = await database.withTenant(tenantId, (tx) =>
    tx
      .select({
        siteId: dataSources.siteId,
        connectorId: dataSources.connectorId,
        configEncrypted: dataSources.configEncrypted,
        schedule: dataSources.schedule,
        syncState: dataSources.syncState,
        language: sites.defaultLocale,
      })
      .from(dataSources)
      .innerJoin(sites, eq(sites.id, dataSources.siteId))
      .innerJoin(tenants, eq(tenants.id, dataSources.tenantId))
      .where(and(eq(dataSources.id, sourceId), eq(tenants.status, 'active'))),
  );
  return row;
}

async function run(deps: SyncDependencies, request: SyncRequest, source: Source) {
  const { tenantId, sourceId, signal } = request;
  const connector = getConnector(source.connectorId);
  if (!connector) throw new SourceError('This type of source is not supported');
  const config = connector.manifest.configSchema.safeParse(
    source.configEncrypted ? deps.secrets.decrypt(source.configEncrypted, sourceId) : {},
  );
  if (!config.success) throw new SourceError('The settings of this source are not valid');

  const owner: ItemOwner = { tenantId, siteId: source.siteId, sourceId };
  /** Unreadable items: they still exist in the shop. */
  const unreadable = new Set<string>();
  const summary: SyncSummary = {
    status: 'ok',
    added: 0,
    changed: 0,
    unchanged: 0,
    deleted: 0,
    held: 0,
    skipped: 0,
  };
  const context: SyncContext<unknown> = {
    config: config.data,
    language: source.language,
    now: new Date(),
    fetch: deps.fetch,
    waitForHost: deps.waitForHost,
    ...(source.syncState && !request.confirmDeletions ? { state: source.syncState } : {}),
    onIssue: (issue) => {
      summary.skipped++;
      if (issue.itemId !== undefined) unreadable.add(issue.itemId);
    },
    signal,
  };

  const results = await fetchAll(connector, context);
  for (const { kind, result } of results) {
    if (result.unchanged) continue;
    await store(deps.database, kind, owner, result, { unreadable, summary, request });
  }
  if (results.every((r) => r.result.unchanged)) summary.status = 'unchanged';
  if (summary.held > 0) summary.status = 'held';
  const states = results.map((r) => (r.result.unchanged ? undefined : r.result.nextState));
  const nextState = summary.status === 'ok' ? Object.assign({}, ...states) : undefined;
  return { summary, nextState: nextState as Record<string, string> | undefined };
}

type Fetched =
  | { kind: 'product'; result: SyncResult<CanonicalProduct> }
  | { kind: 'page'; result: SyncResult<CanonicalPage> };

async function fetchAll(connector: Connector, context: SyncContext<unknown>): Promise<Fetched[]> {
  const results: Fetched[] = [];
  if (connector.syncCatalog) {
    results.push({ kind: 'product', result: await connector.syncCatalog(context) });
  }
  if (connector.syncContent) {
    results.push({ kind: 'page', result: await connector.syncContent(context) });
  }
  if (results.length === 0) throw new SourceError('This source sends its data itself');
  return results;
}

async function store(
  database: Database,
  kind: ItemKind,
  owner: ItemOwner,
  result: Extract<SyncResult<CanonicalProduct | CanonicalPage>, { unchanged: false }>,
  run: { unreadable: Set<string>; summary: SyncSummary; request: SyncRequest },
): Promise<void> {
  const { summary, unreadable, request } = run;
  // Read before the sync, so items that arrive meanwhile are not taken for missing ones.
  const before = await database.withTenant(owner.tenantId, (tx) =>
    listSourceItems(tx, kind, owner),
  );
  const seen = new Set<string>();

  const save = async (batch: (CanonicalProduct | CanonicalPage)[]) => {
    request.signal.throwIfAborted();
    const saved = await database.withTenant(owner.tenantId, (tx) =>
      kind === 'product'
        ? saveProducts(tx, owner, batch as CanonicalProduct[])
        : savePages(tx, owner, batch as CanonicalPage[]),
    );
    for (const outcome of saved.values()) summary[outcome]++;
  };
  let batch: (CanonicalProduct | CanonicalPage)[] = [];
  for await (const item of result.items) {
    // The first of two items with one ID wins; otherwise they would overwrite each other every time.
    if (seen.has(item.externalId)) {
      summary.skipped++;
      continue;
    }
    seen.add(item.externalId);
    batch.push(item);
    if (batch.length >= BATCH_SIZE) {
      await save(batch);
      batch = [];
    }
  }
  await save(batch);
  if (seen.size === 0 && summary.skipped > 0) {
    throw new SourceError(`None of the ${summary.skipped} items could be read`);
  }

  // Reached only after a complete read: any failure above has thrown.
  const missing = before.filter((id) => !seen.has(id) && !unreadable.has(id));
  if (missing.length * 2 > before.length && !request.confirmDeletions) {
    summary.held += missing.length;
    return;
  }
  for (let i = 0; i < missing.length; i += BATCH_SIZE) {
    const ids = missing.slice(i, i + BATCH_SIZE).sort();
    summary.deleted += await database.withTenant(owner.tenantId, (tx) =>
      deleteItems(tx, kind, owner, ids),
    );
  }
}
