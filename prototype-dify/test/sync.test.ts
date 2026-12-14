import { describe, expect, it } from 'vitest';
import { CHUNK_SEPARATOR, DATASETS, META, PROCESS_RULES } from '../src/config.ts';
import { type SyncDoc, withHash } from '../src/doc.ts';
import { planSync, syncDataset } from '../src/sync.ts';
import { FakeDify } from './fake-dify.ts';

const doc = (id: string, text = `text ${id}`): SyncDoc => ({
  externalId: id,
  name: `Product ${id}`,
  text,
  docLanguage: 'Czech',
});
const hashed = (docs: SyncDoc[]) => docs.map((d) => withHash(d, PROCESS_RULES.products));
const quiet = { log: () => {} };

describe('syncDataset', () => {
  it('creates the knowledge base, documents and metadata on the first run', async () => {
    const api = new FakeDify();
    const res = await syncDataset(api, 'products', hashed([doc('A'), doc('B')]), quiet);

    expect(res.plan.create).toHaveLength(2);
    const ds = api.datasets.get(res.datasetId ?? '');
    expect(ds?.spec.name).toBe(DATASETS.products.name);
    expect(ds?.spec.embedding.model).toBe('voyage-4');
    const docs = [...(ds?.docs.values() ?? [])];
    expect(docs.map((d) => d.metadata[META.externalId]).sort()).toEqual(['A', 'B']);
    expect(docs[0]?.input.processRule.rules.segmentation.separator).toBe(CHUNK_SEPARATOR);
    expect(
      docs[0]?.input.processRule.rules.pre_processing_rules.find(
        (r) => r.id === 'remove_urls_emails',
      )?.enabled,
    ).toBe(false);
  });

  it('does nothing on a second run with the same source', async () => {
    const api = new FakeDify();
    await syncDataset(api, 'products', hashed([doc('A'), doc('B')]), quiet);
    api.calls = [];
    const res = await syncDataset(api, 'products', hashed([doc('A'), doc('B')]), quiet);
    expect(res.plan).toMatchObject({ create: [], update: [], delete: [], unchanged: 2 });
    expect(api.calls).toEqual([]);
  });

  it('creates, updates and deletes after the source changed', async () => {
    const api = new FakeDify();
    await syncDataset(api, 'products', hashed([doc('A'), doc('B'), doc('C'), doc('D')]), quiet);
    api.calls = [];
    await syncDataset(
      api,
      'products',
      hashed([doc('A', 'new price'), doc('B'), doc('C'), doc('E')]),
      quiet,
    );
    expect(api.calls.sort()).toEqual(['create Product E', 'delete Product D', 'update Product A']);

    const res = await syncDataset(
      api,
      'products',
      hashed([doc('A', 'new price'), doc('B'), doc('C'), doc('E')]),
      quiet,
    );
    expect(res.plan.unchanged).toBe(4);
  });

  it('removes documents it does not manage and duplicates', async () => {
    const api = new FakeDify();
    const { datasetId } = await syncDataset(api, 'products', hashed([doc('A')]), quiet);
    const id = datasetId ?? '';
    await api.createDocument(id, {
      name: 'manual upload',
      text: 'x',
      docLanguage: 'Czech',
      processRule: PROCESS_RULES.products,
    });
    const dup = await api.createDocument(id, {
      name: 'dup',
      text: 'x',
      docLanguage: 'Czech',
      processRule: PROCESS_RULES.products,
    });
    const fields = await api.listMetadataFields(id);
    await api.setMetadata(
      id,
      dup.id,
      fields.map((f) => ({ ...f, value: f.name === META.externalId ? 'A' : 'old' })),
    );

    api.calls = [];
    await syncDataset(api, 'products', hashed([doc('A')]), quiet);
    expect(api.calls.sort()).toEqual(['delete dup', 'delete manual upload']);
  });

  it('refuses an empty source and a mass delete', async () => {
    const api = new FakeDify();
    await expect(syncDataset(api, 'products', [], quiet)).rejects.toThrow(/empty source/);

    await syncDataset(api, 'products', hashed(['A', 'B', 'C', 'D'].map((i) => doc(i))), quiet);
    await expect(syncDataset(api, 'products', hashed([doc('A')]), quiet)).rejects.toThrow(
      /would delete 3 of 4/,
    );
    const res = await syncDataset(api, 'products', hashed([doc('A')]), {
      ...quiet,
      allowMassDelete: true,
    });
    expect(res.plan.delete).toHaveLength(3);
  });

  it('dry run plans without writing', async () => {
    const api = new FakeDify();
    const res = await syncDataset(api, 'products', hashed([doc('A')]), { ...quiet, dryRun: true });
    expect(res.plan.create).toHaveLength(1);
    expect(api.datasets.size).toBe(0);
  });
});

describe('planSync', () => {
  it('re-uploads a document whose indexing failed', () => {
    const [a] = hashed([doc('A')]);
    if (!a) throw new Error('fixture');
    const plan = planSync(
      [a],
      [
        {
          id: 'd1',
          name: 'A',
          indexingStatus: 'error',
          metadata: { [META.externalId]: 'A', [META.contentHash]: a.contentHash },
        },
      ],
    );
    expect(plan.update).toHaveLength(1);
  });

  it('rejects duplicate source IDs', () => {
    expect(() => planSync(hashed([doc('A'), doc('A')]), [])).toThrow(/duplicate externalId/);
  });

  it('hash changes with the chunking rule', () => {
    const [p] = hashed([doc('A')]);
    const q = withHash(doc('A'), PROCESS_RULES.pages);
    expect(p?.contentHash).not.toBe(q.contentHash);
  });
});
