import { createHash } from 'node:crypto';
import { createVoyageClient, type VoyageClientOptions, VoyageError } from './voyage.ts';

export type EmbedInput = 'document' | 'query';

/**
 * Turns text into dense vectors. `id` names model and size; it is part of the collection name, so
 * vectors of two models never meet in one collection.
 */
export interface Embedder {
  readonly id: string;
  readonly dimensions: number;
  embed(texts: string[], input: EmbedInput, signal?: AbortSignal): Promise<number[][]>;
}

/** Voyage limits for voyage-4: 1,000 inputs and 320K tokens per request. We stay well below. */
const MAX_INPUTS = 128;
/** About 100K tokens even for text that tokenises badly (2 characters per token). */
const MAX_CHARS = 200_000;

export interface VoyageEmbedderOptions extends VoyageClientOptions {
  /** Default `voyage-4`. */
  model?: string;
  /** voyage-4 supports 256, 512, 1024 (default) and 2048. */
  dimensions?: number;
}

export function createVoyageEmbedder(options: VoyageEmbedderOptions): Embedder {
  const post = createVoyageClient(options);
  const model = options.model ?? 'voyage-4';
  const dimensions = options.dimensions ?? 1024;

  return {
    id: `${model}-${dimensions}`,
    dimensions,
    async embed(texts, input, signal) {
      const out: number[][] = [];
      for (const batch of batches(texts)) {
        const response = await post<{ data?: { embedding?: unknown; index?: unknown }[] }>(
          '/embeddings',
          { input: batch, model, input_type: input, output_dimension: dimensions },
          signal,
        );
        const vectors = new Array<number[]>(batch.length);
        for (const item of response.data ?? []) {
          const { embedding, index } = item;
          if (
            typeof index === 'number' &&
            Array.isArray(embedding) &&
            embedding.length === dimensions
          ) {
            vectors[index] = embedding as number[];
          }
        }
        // A plain loop: `some` would skip the empty slots of a sparse array.
        for (let i = 0; i < batch.length; i++) {
          if (vectors[i] === undefined) {
            throw new VoyageError('Voyage /embeddings: unexpected response');
          }
        }
        if (vectors.length !== batch.length) {
          throw new VoyageError('Voyage /embeddings: unexpected response');
        }
        out.push(...vectors);
      }
      return out;
    },
  };
}

function* batches(texts: string[]): Generator<string[]> {
  let batch: string[] = [];
  let chars = 0;
  for (const text of texts) {
    if (batch.length > 0 && (batch.length >= MAX_INPUTS || chars + text.length > MAX_CHARS)) {
      yield batch;
      batch = [];
      chars = 0;
    }
    batch.push(text);
    chars += text.length;
  }
  if (batch.length > 0) yield batch;
}

/**
 * For tests and for local development without a Voyage key. Deterministic: hashed words and
 * character trigrams, so texts that share words are close. Never good enough to measure quality.
 */
export function createFakeEmbedder(dimensions = 256): Embedder {
  return {
    id: `fake-${dimensions}`,
    dimensions,
    async embed(texts) {
      return texts.map((text) => fakeVector(text, dimensions));
    },
  };
}

function fakeVector(text: string, dimensions: number): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  const words = foldText(text).match(/[\p{L}\p{N}]+/gu) ?? [];
  const add = (feature: string, weight: number) => {
    const hash = createHash('sha256').update(feature).digest();
    const slot = hash.readUInt32BE(0) % dimensions;
    vector[slot] = (vector[slot] ?? 0) + ((hash[4] ?? 0) & 1 ? weight : -weight);
  };
  for (const word of words) {
    add(`w:${word}`, 1);
    const padded = ` ${word} `;
    for (let i = 0; i + 3 <= padded.length; i++) add(`t:${padded.slice(i, i + 3)}`, 0.5);
  }
  const norm = Math.hypot(...vector);
  // A vector of zeros has no direction; cosine distance needs one.
  if (norm === 0) {
    vector[0] = 1;
    return vector;
  }
  return vector.map((v) => v / norm);
}

/** Lowercase, without diacritics: "Běžecké" → "bezecke". */
export function foldText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}
