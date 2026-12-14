import {
  DATASETS,
  type DatasetKind,
  EMBEDDING,
  META,
  PROCESS_RULES,
  RETRIEVAL_MODEL,
} from './config.ts';
import type { KnowledgeApi, RemoteDoc } from './dify.ts';
import type { HashedDoc } from './doc.ts';

/**
 * Idempotent sync of one knowledge base. The state lives in Dify: each document carries its
 * `external_id` and `content_hash` as document metadata, so there is no local state file to lose.
 */
export interface SyncPlan {
  create: HashedDoc[];
  update: { doc: HashedDoc; remote: RemoteDoc }[];
  unchanged: number;
  delete: { remote: RemoteDoc; reason: 'removed' | 'duplicate' | 'unmanaged' }[];
}

export function planSync(desired: HashedDoc[], remote: RemoteDoc[]): SyncPlan {
  const ids = new Set<string>();
  for (const d of desired) {
    if (ids.has(d.externalId)) throw new Error(`duplicate externalId ${d.externalId}`);
    ids.add(d.externalId);
  }

  const plan: SyncPlan = { create: [], update: [], unchanged: 0, delete: [] };
  const byId = new Map<string, RemoteDoc>();
  for (const r of remote) {
    const id = r.metadata[META.externalId];
    if (typeof id !== 'string' || id === '') plan.delete.push({ remote: r, reason: 'unmanaged' });
    else if (byId.has(id)) plan.delete.push({ remote: r, reason: 'duplicate' });
    else byId.set(id, r);
  }

  for (const doc of desired) {
    const r = byId.get(doc.externalId);
    // An errored document is re-uploaded even when its hash matches.
    const healthy = r?.indexingStatus !== 'error';
    if (!r) plan.create.push(doc);
    else if (r.metadata[META.contentHash] !== doc.contentHash || !healthy)
      plan.update.push({ doc, remote: r });
    else plan.unchanged++;
  }
  for (const [id, r] of byId) if (!ids.has(id)) plan.delete.push({ remote: r, reason: 'removed' });
  return plan;
}

export interface SyncOptions {
  dryRun?: boolean;
  /** Allow deleting more than half of the documents in one run (normally a sign of a bad feed). */
  allowMassDelete?: boolean;
  log?: (line: string) => void;
}

export interface SyncResult {
  datasetId: string | undefined;
  plan: SyncPlan;
  /** Batches to wait for (create and update). */
  batches: string[];
}

export async function ensureDataset(api: KnowledgeApi, kind: DatasetKind): Promise<string> {
  const { name, description } = DATASETS[kind];
  return (
    (await api.findDataset(name)) ??
    api.createDataset({ name, description, embedding: EMBEDDING, retrievalModel: RETRIEVAL_MODEL })
  );
}

async function ensureMetaFields(api: KnowledgeApi, datasetId: string) {
  const fields = await api.listMetadataFields(datasetId);
  const find = async (name: string) =>
    fields.find((f) => f.name === name)?.id ?? api.createMetadataField(datasetId, name);
  return { externalId: await find(META.externalId), contentHash: await find(META.contentHash) };
}

export async function syncDataset(
  api: KnowledgeApi,
  kind: DatasetKind,
  desired: HashedDoc[],
  opts: SyncOptions = {},
): Promise<SyncResult> {
  const log = opts.log ?? (() => {});
  if (desired.length === 0) {
    throw new Error(
      `${kind}: nothing to upload; refusing to sync an empty source (would delete all)`,
    );
  }

  const existingId = await api.findDataset(DATASETS[kind].name);
  const remote = existingId ? await api.listDocuments(existingId) : [];
  const plan = planSync(desired, remote);
  log(
    `${kind}: ${plan.create.length} create, ${plan.update.length} update, ` +
      `${plan.delete.length} delete, ${plan.unchanged} unchanged`,
  );

  const removed = plan.delete.filter((d) => d.reason === 'removed').length;
  if (!opts.allowMassDelete && remote.length >= 4 && removed > remote.length / 2) {
    throw new Error(
      `${kind}: would delete ${removed} of ${remote.length} documents; ` +
        'check the source or pass --allow-mass-delete',
    );
  }
  if (opts.dryRun) return { datasetId: existingId, plan, batches: [] };

  const datasetId = existingId ?? (await ensureDataset(api, kind));
  const field = await ensureMetaFields(api, datasetId);
  const rule = PROCESS_RULES[kind];
  const batches: string[] = [];

  const upload = async (doc: HashedDoc, remoteId?: string) => {
    const input = {
      name: doc.name,
      text: doc.text,
      docLanguage: doc.docLanguage,
      processRule: rule,
    };
    const res = remoteId
      ? await api.updateDocument(datasetId, remoteId, input)
      : await api.createDocument(datasetId, input);
    await api.setMetadata(datasetId, res.id, [
      { id: field.externalId, name: META.externalId, value: doc.externalId },
      { id: field.contentHash, name: META.contentHash, value: doc.contentHash },
    ]);
    batches.push(res.batch);
    log(`  ${remoteId ? 'updated' : 'created'} ${doc.externalId} "${doc.name}"`);
  };

  for (const doc of plan.create) await upload(doc);
  for (const { doc, remote: r } of plan.update) await upload(doc, r.id);
  for (const { remote: r, reason } of plan.delete) {
    await api.deleteDocument(datasetId, r.id);
    log(`  deleted "${r.name}" (${reason})`);
  }
  return { datasetId, plan, batches };
}

const TERMINAL = new Set(['completed', 'error', 'paused', 'stopped']);

/** Waits until every batch is indexed; returns the documents that did not complete. */
export async function waitForIndexing(
  api: KnowledgeApi,
  datasetId: string,
  batches: string[],
  { timeoutMs = 600_000, intervalMs = 2_000 } = {},
): Promise<{ id: string; error: string }[]> {
  const deadline = Date.now() + timeoutMs;
  const failed: { id: string; error: string }[] = [];
  for (const batch of new Set(batches)) {
    for (;;) {
      const statuses = await api.indexingStatus(datasetId, batch);
      if (statuses.every((s) => TERMINAL.has(s.status))) {
        for (const s of statuses)
          if (s.status !== 'completed') failed.push({ id: s.id, error: s.error ?? s.status });
        break;
      }
      if (Date.now() > deadline) throw new Error(`indexing of batch ${batch} timed out`);
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }
  return failed;
}
