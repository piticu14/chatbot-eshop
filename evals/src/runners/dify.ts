import type { EvalCase, EvalRunRecord, EvalSource } from '@eshop-chat/contracts';
import { z } from 'zod';
import type { Shop } from '../shop.ts';

/**
 * Track A runner (guide A-06): sends a case to the Dify Chatflow app's service API
 * (`POST /v1/chat-messages`, blocking mode, Dify 1.21.0) and turns the reply into an
 * EvalRunRecord. Cases with history replay the shopper's earlier messages in the same Dify
 * conversation (Dify keeps the history itself; assistant turns cannot be injected).
 */
const Resource = z.object({
  document_name: z.string(),
  dataset_name: z.string().nullish(),
  score: z.number().nullish(),
  content: z.string().nullish(),
});
const Usage = z.object({
  prompt_tokens: z.number(),
  completion_tokens: z.number(),
  total_price: z.union([z.string(), z.number()]).nullish(),
  time_to_first_token: z.number().nullish(),
});
const Reply = z.object({
  answer: z.string(),
  conversation_id: z.string(),
  metadata: z
    .object({ retriever_resources: z.array(Resource).nullish(), usage: Usage.nullish() })
    .nullish(),
});
export type DifyReply = z.infer<typeof Reply>;

export interface ChatTransport {
  send(
    query: string,
    user: string,
    conversationId: string,
  ): Promise<{ reply: DifyReply; ms: number }>;
}

export function difyTransport(baseUrl: string, apiKey: string): ChatTransport {
  const url = `${baseUrl.replace(/\/+$/, '')}/chat-messages`;
  return {
    async send(query, user, conversationId) {
      for (let attempt = 1; ; attempt++) {
        const start = performance.now();
        const res = await fetch(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query,
            inputs: {},
            response_mode: 'blocking',
            user,
            conversation_id: conversationId,
          }),
          signal: AbortSignal.timeout(180_000),
        });
        const text = await res.text();
        const ms = performance.now() - start;
        if (res.ok) return { reply: Reply.parse(JSON.parse(text)), ms };
        if (attempt < 3 && (res.status === 429 || res.status >= 500)) {
          await new Promise((r) => setTimeout(r, 2000 * attempt));
          continue;
        }
        throw new Error(`Dify ${res.status}: ${text.slice(0, 300)}`);
      }
    },
  };
}

/** Product card → its "Kód produktu" line; page section → the page id by its title. */
export function sourceKey(r: z.infer<typeof Resource>, shop: Shop): string | undefined {
  const content = r.content ?? '';
  const code = /Kód produktu:\s*(\S+)/.exec(content)?.[1];
  if (code && shop.itemsByKey.has(code)) return code;
  const page = shop.pageIdByTitle.get(r.document_name);
  return page ? `page:${page}` : undefined;
}

export function toSources(reply: DifyReply, shop: Shop): EvalSource[] {
  return (reply.metadata?.retriever_resources ?? []).map((r) => {
    const key = sourceKey(r, shop);
    return {
      ...(key ? { key } : {}),
      title: r.document_name,
      score: r.score ?? null,
      content: r.content ?? '',
    };
  });
}

export async function runCase(
  c: EvalCase,
  t: ChatTransport,
  shop: Shop,
  model: string,
  runId: string,
): Promise<EvalRunRecord> {
  const user = `eval-${runId}-${c.id}`;
  let conversationId = '';
  const earlierTurns: EvalRunRecord['earlierTurns'] = [];
  const base = { caseId: c.id, target: 'dify' as const, model, ranAt: new Date().toISOString() };
  try {
    for (const h of c.history ?? []) {
      if (h.role !== 'user') continue;
      const { reply } = await t.send(h.content, user, conversationId);
      conversationId = reply.conversation_id;
      earlierTurns.push({ question: h.content, answer: reply.answer });
    }
    const { reply, ms } = await t.send(c.question, user, conversationId);
    const u = reply.metadata?.usage;
    const price =
      u?.total_price === undefined || u?.total_price === null ? null : Number(u.total_price);
    return {
      ...base,
      earlierTurns,
      answer: reply.answer,
      sources: toSources(reply, shop),
      usage: {
        inputTokens: u?.prompt_tokens ?? 0,
        outputTokens: u?.completion_tokens ?? 0,
        costUsd: price !== null && Number.isFinite(price) ? price : null,
        ttftMs:
          u?.time_to_first_token === undefined || u?.time_to_first_token === null
            ? null
            : Math.round(u.time_to_first_token * 1000),
        latencyMs: Math.round(ms),
      },
    };
  } catch (err) {
    return {
      ...base,
      earlierTurns,
      answer: '',
      sources: [],
      usage: { inputTokens: 0, outputTokens: 0, costUsd: null, ttftMs: null, latencyMs: 0 },
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
