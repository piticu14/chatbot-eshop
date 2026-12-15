import type { ProductCard } from '@eshop-chat/contracts';

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface AnswerSource {
  id: string;
  url: string;
  title: string;
}

export type AnswerPart =
  | { type: 'text'; text: string }
  | { type: 'products'; products: ProductCard[] }
  | { type: 'source'; source: AnswerSource };

export interface AnswerRequest {
  /** Earlier turns plus the new question, oldest first. Loaded by the server, never sent by the browser. */
  turns: ChatTurn[];
  /** Aborts when the shopper stops or leaves. The model must stop promptly, to stop the cost. */
  signal: AbortSignal;
}

export interface AnswerModel {
  readonly name: string;
  stream(request: AnswerRequest): AsyncIterable<AnswerPart>;
}
