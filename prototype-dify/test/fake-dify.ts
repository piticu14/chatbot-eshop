import type {
  DatasetSpec,
  DocInput,
  IndexingStatus,
  KnowledgeApi,
  MetadataValue,
  RemoteDoc,
} from '../src/dify.ts';

interface FakeDoc extends RemoteDoc {
  input: DocInput;
}

/** In-memory Dify Knowledge API: no network, no paid calls (CLAUDE.md). */
export class FakeDify implements KnowledgeApi {
  datasets = new Map<
    string,
    { spec: DatasetSpec; fields: { id: string; name: string }[]; docs: Map<string, FakeDoc> }
  >();
  calls: string[] = [];
  #seq = 0;

  #id(prefix: string): string {
    return `${prefix}-${++this.#seq}`;
  }

  #ds(id: string) {
    const ds = this.datasets.get(id);
    if (!ds) throw new Error(`no dataset ${id}`);
    return ds;
  }

  async findDataset(name: string) {
    return [...this.datasets].find(([, d]) => d.spec.name === name)?.[0];
  }

  async createDataset(spec: DatasetSpec) {
    const id = this.#id('ds');
    this.datasets.set(id, { spec, fields: [], docs: new Map() });
    this.calls.push(`createDataset ${spec.name}`);
    return id;
  }

  async listMetadataFields(datasetId: string) {
    return [...this.#ds(datasetId).fields];
  }

  async createMetadataField(datasetId: string, name: string) {
    const id = this.#id('meta');
    this.#ds(datasetId).fields.push({ id, name });
    return id;
  }

  async listDocuments(datasetId: string): Promise<RemoteDoc[]> {
    return [...this.#ds(datasetId).docs.values()].map(({ input: _, ...d }) => ({
      ...d,
      metadata: { ...d.metadata },
    }));
  }

  async createDocument(datasetId: string, input: DocInput) {
    const id = this.#id('doc');
    this.#ds(datasetId).docs.set(id, {
      id,
      name: input.name,
      indexingStatus: 'completed',
      metadata: {},
      input,
    });
    this.calls.push(`create ${input.name}`);
    return { id, batch: this.#id('batch') };
  }

  async updateDocument(datasetId: string, docId: string, input: DocInput) {
    const doc = this.#ds(datasetId).docs.get(docId);
    if (!doc) throw new Error(`no document ${docId}`);
    Object.assign(doc, { name: input.name, input, indexingStatus: 'completed' });
    this.calls.push(`update ${input.name}`);
    return { id: docId, batch: this.#id('batch') };
  }

  async deleteDocument(datasetId: string, docId: string) {
    const doc = this.#ds(datasetId).docs.get(docId);
    this.#ds(datasetId).docs.delete(docId);
    this.calls.push(`delete ${doc?.name ?? docId}`);
  }

  async setMetadata(datasetId: string, docId: string, values: MetadataValue[]) {
    const ds = this.#ds(datasetId);
    const doc = ds.docs.get(docId);
    if (!doc) throw new Error(`no document ${docId}`);
    for (const v of values) {
      if (!ds.fields.some((f) => f.id === v.id && f.name === v.name))
        throw new Error(`bad field ${v.name}`);
    }
    doc.metadata = Object.fromEntries(values.map((v) => [v.name, v.value]));
  }

  async indexingStatus(_datasetId: string, batch: string): Promise<IndexingStatus[]> {
    return [{ id: batch, status: 'completed', error: null }];
  }
}
