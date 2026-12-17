import type { AnswerContext, AnswerModel, AnswerReport, AnswerSource } from '@eshop-chat/agent';
import type { ChatMessageMetadata, ProductCard } from '@eshop-chat/contracts';
import { createUIMessageStream, createUIMessageStreamResponse, type UIMessage } from 'ai';
import type { FinishedAnswer, StartedAnswer } from './conversations.ts';
import { logError } from './errors.ts';

type ChatMessage = UIMessage<ChatMessageMetadata, { products: ProductCard[] }>;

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
  save(answer: FinishedAnswer): Promise<void>;
}): Response {
  const { model, started, save } = options;
  const cancel = new AbortController();
  const signal = AbortSignal.any([options.signal, cancel.signal]);
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);

  const stream = createUIMessageStream<ChatMessage>({
    async execute({ writer }) {
      const products: ProductCard[] = [];
      const sources: AnswerSource[] = [];
      let text = '';
      let report: AnswerReport | undefined;
      let ttftMs: number | null = null;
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
          if (part.type === 'text') {
            ttftMs ??= elapsed();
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
