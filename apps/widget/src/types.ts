import type { ProductCard, PublicSite } from '@eshop-chat/contracts';

export interface Source {
  id: string;
  url: string;
  title: string;
}

export type MessageState = 'streaming' | 'done' | 'stopped' | 'failed';

export interface UserMessage {
  role: 'user';
  id: string;
  text: string;
}

export interface AssistantMessage {
  role: 'assistant';
  id: string;
  text: string;
  products: ProductCard[];
  sources: Source[];
  state: MessageState;
  /** Set with `state: 'failed'`. */
  error?: FailureReason;
  feedback?: 'up' | 'down' | null;
  /** False once the session that owns the answer is gone. */
  canRate: boolean;
}

/** A line from the widget itself, not from the shopper or the assistant. */
export interface NoteMessage {
  role: 'note';
  id: string;
}

export type Message = UserMessage | AssistantMessage | NoteMessage;
export type FailureReason = 'busy' | 'failed';

export interface Session {
  token: string;
  expiresAt: string;
  site: PublicSite;
}

/** What the shop's page can listen to with `EshopChat.on()`. */
export interface ChatEvents {
  open: undefined;
  close: undefined;
  message: { role: 'user' | 'assistant'; text: string };
  /** The shopper clicked "Add to cart". The page does the adding; the widget never does. */
  add_to_cart: { externalId: string; quantity: number; product: ProductCard };
}
