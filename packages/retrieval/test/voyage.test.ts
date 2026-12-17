import { describe, expect, it } from 'vitest';
import { createVoyageEmbedder } from '../src/embedder.ts';
import { createVoyageReranker } from '../src/reranker.ts';
import { VoyageError } from '../src/voyage.ts';

/** Responses shaped as in the Voyage API reference (checked 2026-12-17). No network, no costs. */
interface Call {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function fakeFetch(...responses: (Response | ((call: Call) => Response))[]) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    const call = {
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)),
    };
    calls.push(call);
    const next = responses.shift();
    if (!next) throw new Error('unexpected call');
    return typeof next === 'function' ? next(call) : next;
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const embeddings = (call: Call, dims = 4) =>
  json({
    object: 'list',
    data: (call.body.input as string[]).map((_, index) => ({
      object: 'embedding',
      embedding: Array.from({ length: dims }, (_, i) => (index + 1) / (i + 1)),
      index,
    })),
    model: 'voyage-4',
    usage: { total_tokens: 10 },
  });

describe('Voyage embedder', () => {
  it('sends model, input type and size, and keeps the input order', async () => {
    const { fn, calls } = fakeFetch((call) => embeddings(call));
    const embedder = createVoyageEmbedder({ apiKey: 'test-key', fetch: fn, dimensions: 4 });
    const vectors = await embedder.embed(['a', 'b'], 'query');

    expect(embedder.id).toBe('voyage-4-4');
    expect(calls[0]?.url).toBe('https://api.voyageai.com/v1/embeddings');
    expect(calls[0]?.headers.authorization).toBe('Bearer test-key');
    expect(calls[0]?.body).toEqual({
      input: ['a', 'b'],
      model: 'voyage-4',
      input_type: 'query',
      output_dimension: 4,
    });
    expect(vectors.map((v) => v[0])).toEqual([1, 2]);
  });

  it('accepts results in any order', async () => {
    const { fn } = fakeFetch(() =>
      json({
        data: [
          { embedding: [2, 2], index: 1 },
          { embedding: [1, 1], index: 0 },
        ],
      }),
    );
    const embedder = createVoyageEmbedder({ apiKey: 'k', fetch: fn, dimensions: 2 });
    expect(await embedder.embed(['x', 'y'], 'document')).toEqual([
      [1, 1],
      [2, 2],
    ]);
  });

  it('splits large inputs into batches of at most 128 texts', async () => {
    const { fn, calls } = fakeFetch(
      (c) => embeddings(c),
      (c) => embeddings(c),
      (c) => embeddings(c),
    );
    const embedder = createVoyageEmbedder({ apiKey: 'k', fetch: fn, dimensions: 4 });
    const texts = Array.from({ length: 300 }, (_, i) => `text ${i}`);
    const vectors = await embedder.embed(texts, 'document');

    expect(calls.map((c) => (c.body.input as string[]).length)).toEqual([128, 128, 44]);
    expect(vectors).toHaveLength(300);
  });

  it('retries rate limits and server errors, then succeeds', async () => {
    const { fn, calls } = fakeFetch(
      json({ detail: 'rate limit' }, 429),
      json({ detail: 'oops' }, 503),
      (c) => embeddings(c),
    );
    const embedder = createVoyageEmbedder({
      apiKey: 'k',
      fetch: fn,
      dimensions: 4,
      retryDelayMs: 1,
    });
    await expect(embedder.embed(['a'], 'document')).resolves.toHaveLength(1);
    expect(calls).toHaveLength(3);
  });

  it('does not retry a rejected key, and the error shows no shop text', async () => {
    const { fn, calls } = fakeFetch(
      json({ detail: 'Invalid key for input "secret shop text"' }, 401),
    );
    const embedder = createVoyageEmbedder({ apiKey: 'k', fetch: fn, retryDelayMs: 1 });
    const error = await embedder.embed(['secret shop text'], 'document').catch((e) => e);

    expect(error).toBeInstanceOf(VoyageError);
    expect(error.status).toBe(401);
    expect(error.message).not.toContain('secret');
    expect(calls).toHaveLength(1);
  });

  it('gives up after the last attempt', async () => {
    const { fn, calls } = fakeFetch(json({}, 500), json({}, 500));
    const embedder = createVoyageEmbedder({ apiKey: 'k', fetch: fn, attempts: 2, retryDelayMs: 1 });
    await expect(embedder.embed(['a'], 'document')).rejects.toThrow('HTTP 500');
    expect(calls).toHaveLength(2);
  });

  it('rejects a response with missing or wrong-sized vectors', async () => {
    const { fn } = fakeFetch(json({ data: [{ embedding: [1, 2, 3], index: 0 }] }));
    const embedder = createVoyageEmbedder({ apiKey: 'k', fetch: fn, dimensions: 4 });
    await expect(embedder.embed(['a', 'b'], 'document')).rejects.toThrow('unexpected response');
  });

  it('refuses to start without a key', () => {
    expect(() => createVoyageEmbedder({ apiKey: '' })).toThrow('VOYAGE_API_KEY');
  });
});

describe('Voyage reranker', () => {
  it('sends query, documents and model, and returns results best first', async () => {
    const { fn, calls } = fakeFetch(
      json({
        object: 'list',
        data: [
          { relevance_score: 0.2, index: 0 },
          { relevance_score: 0.9, index: 1 },
        ],
        model: 'rerank-2.5-lite',
        usage: { total_tokens: 20 },
      }),
    );
    const reranker = createVoyageReranker({ apiKey: 'k', fetch: fn });
    const results = await reranker.rerank('boty', ['bunda', 'boty']);

    expect(calls[0]?.url).toBe('https://api.voyageai.com/v1/rerank');
    expect(calls[0]?.body).toEqual({
      query: 'boty',
      documents: ['bunda', 'boty'],
      model: 'rerank-2.5-lite',
    });
    expect(results).toEqual([
      { index: 1, score: 0.9 },
      { index: 0, score: 0.2 },
    ]);
  });

  it('makes no call for no documents', async () => {
    const { fn, calls } = fakeFetch();
    const reranker = createVoyageReranker({ apiKey: 'k', fetch: fn });
    expect(await reranker.rerank('boty', [])).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('rejects an index outside the documents', async () => {
    const { fn } = fakeFetch(json({ data: [{ relevance_score: 0.5, index: 7 }] }));
    const reranker = createVoyageReranker({ apiKey: 'k', fetch: fn });
    await expect(reranker.rerank('q', ['a'])).rejects.toThrow('unexpected response');
  });
});
