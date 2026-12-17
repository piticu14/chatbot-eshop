import type { AnswerContext, AnswerModel, AnswerReport, AnswerSource } from '@eshop-chat/agent';
import type { ChatMessageMetadata, ProductCard } from '@eshop-chat/contracts';
import { createUIMessageStream, createUIMessageStreamResponse, type UIMessage } from 'ai';
import type { FinishedAnswer, StartedAnswer } from './conversations.ts';
import { logError } from './errors.ts';

type ChatMessage = UIMessage<
  ChatMessageMetadata,
  { products: ProductCard[]; status: { activity: string } }
>;

/**
 * Streams an answer as AI SDK UI message stream v1 and saves it exactly once. It is saved before
 * `finish` is sent, so a client that sees `finish` can rely on the stored answer.
 */
export function streamAnswer(options: {
  model: AnswerModel;
  started: StartedAnswer;
  /** Shop profile and tools for real models; omitted for the fake model. */
  context?: AnswerContext | undefined;
  /** Aborts when the client disconnects. */
  signal: AbortSignal;
  /** The whole answer, tools included (B-08). After it, the answer stops and is stored as failed. */
  timeoutMs: number;
  save(answer: FinishedAnswer): Promise<void>;
}): Response {
  const { model, started, save } = options;
  const cancel = new AbortController();
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = AbortSignal.any([options.signal, cancel.signal, timeout]);
  // A timeout is a failure the shopper must see; a disconnect or a stop is a cancellation.
  const timedOut = () => timeout.aborted && !options.signal.aborted && !cancel.signal.aborted;
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);

  const stream = createUIMessageStream<ChatMessage>({
    async execute({ writer }) {
      const products: ProductCard[] = [];
      const sources: AnswerSource[] = [];
      let text = '';
      let report: AnswerReport | undefined;
      let ttftMs: number | null = null;
      /** First status or text part: when the shopper first sees the assistant working (B-08). */
      let firstActivityMs: number | null = null;
      let blocks = 0;
      let openBlock: string | undefined;
      const closeBlock = () => {
        if (openBlock) writer.write({ type: 'text-end', id: openBlock });
        openBlock = undefined;
      };
      const result = (status: FinishedAnswer['status'], errorCode: string | null = null) =>
        save({
          status,
          text,
          products,
          sources,
          model: model.name,
          latencyMs: elapsed(),
          ttftMs,
          firstActivityMs,
          errorCode,
          report,
        });

      writer.write({
        type: 'start',
        messageId: started.messageId,
        messageMetadata: { conversationId: started.conversationId },
      });
      try {
        const request = {
          turns: started.turns,
          signal,
          ...(options.context ? { context: options.context } : {}),
          onReport: (r: AnswerReport) => {
            report = r;
          },
        };
        for await (const part of model.stream(request)) {
          if (signal.aborted) break;
          if (part.type === 'status') {
            firstActivityMs ??= elapsed();
            // Transient: shown while it matters, never part of the stored message.
            writer.write({
              type: 'data-status',
              data: { activity: part.activity },
              transient: true,
            });
            continue;
          }
          if (part.type === 'text') {
            ttftMs ??= elapsed();
            firstActivityMs ??= ttftMs;
            if (!openBlock) {
              openBlock = `text-${++blocks}`;
              writer.write({ type: 'text-start', id: openBlock });
            }
            text += part.text;
            writer.write({ type: 'text-delta', id: openBlock, delta: part.text });
            continue;
          }
          closeBlock();
          if (part.type === 'products') {
            products.push(...part.products);
            writer.write({ type: 'data-products', data: part.products });
          } else {
            sources.push(part.source);
            const { id, url, title } = part.source;
            writer.write({ type: 'source-url', sourceId: id, url, title });
          }
        }
      } catch (error) {
        // An abort also surfaces as an error from the model; it is not a failure.
        if (!signal.aborted) {
          await result('error', 'model_error');
          throw error;
        }
      }
      if (timedOut()) {
        closeBlock();
        await result('error', 'timeout');
        writer.write({ type: 'error', errorText: 'answer_timeout' });
        return;
      }
      if (signal.aborted) {
        await result('cancelled');
        return;
      }
      closeBlock();
      await result('complete');
      writer.write({ type: 'finish', finishReason: 'stop' });
    },
    onError(error) {
      logError('Answer failed', error);
      return 'answer_failed';
    },
    onEnd({ isCancelled }) {
      if (isCancelled) cancel.abort();
    },
  });
  return createUIMessageStreamResponse({ stream });
}
