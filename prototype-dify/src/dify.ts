import { z } from 'zod';
import type { ProcessRule } from './config.ts';

/**
 * The part of the Dify Knowledge API (service API, `/v1/datasets…`) that ingestion needs. Checked
 * against the Dify 1.21.0 source (`api/controllers/service_api/dataset`). Responses are validated
 * loosely: extra fields are allowed, the fields we read must be present.
 */
export type MetaValue = string | number | null;

export interface RemoteDoc {
  id: string;
  name: string;
  indexingStatus: string | undefined;
  metadata: Record<string, MetaValue>;
}

export interface DocInput {
  name: string;
  text: string;
  docLanguage: string;
  processRule: ProcessRule;
}

export interface MetadataValue {
  id: string;
  name: string;
  value: MetaValue;
}

export interface IndexingStatus {
  id: string;
  status: string;
  error: string | null;
}

export interface DatasetSpec {
  name: string;
  description: string;
  embedding: { provider: string; model: string };
  retrievalModel: unknown;
}

export interface KnowledgeApi {
  findDataset(name: string): Promise<string | undefined>;
  createDataset(spec: DatasetSpec): Promise<string>;
  listMetadataFields(datasetId: string): Promise<{ id: string; name: string }[]>;
  createMetadataField(datasetId: string, name: string): Promise<string>;
  listDocuments(datasetId: string): Promise<RemoteDoc[]>;
  createDocument(datasetId: string, doc: DocInput): Promise<{ id: string; batch: string }>;
  updateDocument(
    datasetId: string,
    docId: string,
    doc: DocInput,
  ): Promise<{ id: string; batch: string }>;
  deleteDocument(datasetId: string, docId: string): Promise<void>;
  setMetadata(datasetId: string, docId: string, values: MetadataValue[]): Promise<void>;
  indexingStatus(datasetId: string, batch: string): Promise<IndexingStatus[]>;
}

const Page = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), has_more: z.boolean() });
const DatasetSchema = z.object({ id: z.string(), name: z.string() });
const MetaFieldSchema = z.object({ id: z.string(), name: z.string() });
const DocSchema = z.object({
  id: z.string(),
  name: z.string(),
  indexing_status: z.string().nullish(),
  doc_metadata: z
    .array(z.object({ name: z.string(), value: z.union([z.string(), z.number(), z.null()]) }))
    .nullish(),
});
const DocCreatedSchema = z.object({ document: z.object({ id: z.string() }), batch: z.string() });
const StatusSchema = z.object({
  data: z.array(
    z.object({ id: z.string(), indexing_status: z.string(), error: z.string().nullish() }),
  ),
});

export class DifyApiError extends Error {
  override readonly name = 'DifyApiError';
  readonly status: number;
  constructor(status: number, method: string, path: string, body: string) {
    super(`Dify ${method} ${path} → ${status}: ${body.slice(0, 500)}`);
    this.status = status;
  }
}

export class DifyKnowledgeClient implements KnowledgeApi {
  readonly #baseUrl: string;
  readonly #apiKey: string;

  constructor(baseUrl: string, apiKey: string) {
    this.#baseUrl = baseUrl.replace(/\/+$/, '');
    this.#apiKey = apiKey;
  }

  async #send(method: string, path: string, body?: unknown): Promise<string> {
    const res = await fetch(`${this.#baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.#apiKey}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    if (!res.ok) throw new DifyApiError(res.status, method, path, text);
    return text;
  }

  async #call<T extends z.ZodType>(
    method: string,
    path: string,
    schema: T,
    body?: unknown,
  ): Promise<z.infer<T>> {
    return schema.parse(JSON.parse(await this.#send(method, path, body)));
  }

  async #all<T extends z.ZodType>(path: string, item: T): Promise<z.infer<T>[]> {
    const out: z.infer<T>[] = [];
    const sep = path.includes('?') ? '&' : '?';
    for (let page = 1; ; page++) {
      const res = await this.#call('GET', `${path}${sep}page=${page}&limit=100`, Page(item));
      out.push(...res.data);
      if (!res.has_more || res.data.length === 0) return out;
    }
  }

  async findDataset(name: string): Promise<string | undefined> {
    const all = await this.#all(`/datasets?keyword=${encodeURIComponent(name)}`, DatasetSchema);
    return all.find((d) => d.name === name)?.id;
  }

  async createDataset(spec: DatasetSpec): Promise<string> {
    const res = await this.#call('POST', '/datasets', DatasetSchema, {
      name: spec.name,
      description: spec.description,
      indexing_technique: 'high_quality',
      permission: 'only_me',
      embedding_model: spec.embedding.model,
      embedding_model_provider: spec.embedding.provider,
      retrieval_model: spec.retrievalModel,
    });
    return res.id;
  }

  async listMetadataFields(datasetId: string): Promise<{ id: string; name: string }[]> {
    const res = await this.#call(
      'GET',
      `/datasets/${datasetId}/metadata`,
      z.object({ doc_metadata: z.array(MetaFieldSchema) }),
    );
    return res.doc_metadata;
  }

  async createMetadataField(datasetId: string, name: string): Promise<string> {
    const res = await this.#call('POST', `/datasets/${datasetId}/metadata`, MetaFieldSchema, {
      type: 'string',
      name,
    });
    return res.id;
  }

  async listDocuments(datasetId: string): Promise<RemoteDoc[]> {
    const docs = await this.#all(`/datasets/${datasetId}/documents`, DocSchema);
    return docs.map((d) => ({
      id: d.id,
      name: d.name,
      indexingStatus: d.indexing_status ?? undefined,
      metadata: Object.fromEntries((d.doc_metadata ?? []).map((m) => [m.name, m.value])),
    }));
  }

  #docBody(doc: DocInput) {
    return {
      name: doc.name,
      text: doc.text,
      doc_form: 'text_model',
      doc_language: doc.docLanguage,
      process_rule: doc.processRule,
    };
  }

  async createDocument(datasetId: string, doc: DocInput): Promise<{ id: string; batch: string }> {
    const res = await this.#call(
      'POST',
      `/datasets/${datasetId}/document/create-by-text`,
      DocCreatedSchema,
      { ...this.#docBody(doc), indexing_technique: 'high_quality' },
    );
    return { id: res.document.id, batch: res.batch };
  }

  async updateDocument(
    datasetId: string,
    docId: string,
    doc: DocInput,
  ): Promise<{ id: string; batch: string }> {
    const res = await this.#call(
      'POST',
      `/datasets/${datasetId}/documents/${docId}/update-by-text`,
      DocCreatedSchema,
      this.#docBody(doc),
    );
    return { id: res.document.id, batch: res.batch };
  }

  async deleteDocument(datasetId: string, docId: string): Promise<void> {
    await this.#send('DELETE', `/datasets/${datasetId}/documents/${docId}`);
  }

  async setMetadata(datasetId: string, docId: string, values: MetadataValue[]): Promise<void> {
    await this.#send('POST', `/datasets/${datasetId}/documents/metadata`, {
      operation_data: [{ document_id: docId, metadata_list: values, partial_update: false }],
    });
  }

  async indexingStatus(datasetId: string, batch: string): Promise<IndexingStatus[]> {
    const res = await this.#call(
      'GET',
      `/datasets/${datasetId}/documents/${batch}/indexing-status`,
      StatusSchema,
    );
    return res.data.map((s) => ({ id: s.id, status: s.indexing_status, error: s.error ?? null }));
  }
}
