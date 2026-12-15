import { z } from 'zod';
import { AvailabilitySchema, HttpUrlSchema, MoneySchema } from './catalog.ts';

/**
 * Public chat API (guide §5.4, B-03). Request objects drop unknown fields on purpose: a tenant, site
 * or customer sent by the browser is never read. Identity comes only from the visitor token.
 */

export const MAX_MESSAGE_LENGTH = 1000;

export const CreateSessionRequestSchema = z.object({
  siteKey: z.string().min(1).max(200),
});
export type CreateSessionRequest = z.infer<typeof CreateSessionRequestSchema>;

export const SessionResponseSchema = z.strictObject({
  token: z.string(),
  /** Call `/v1/chat/sessions/refresh` before this time; an expired token needs a new session. */
  expiresAt: z.iso.datetime(),
});
export type SessionResponse = z.infer<typeof SessionResponseSchema>;

export const SendMessageRequestSchema = z.object({
  /** Omit to start a conversation. The ID comes back in the stream's `start` part. */
  conversationId: z.string().min(1).max(100).optional(),
  text: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
});
export type SendMessageRequest = z.infer<typeof SendMessageRequestSchema>;

/** `messageMetadata` of the stream's `start` part. */
export const ChatMessageMetadataSchema = z.strictObject({ conversationId: z.string() });
export type ChatMessageMetadata = z.infer<typeof ChatMessageMetadataSchema>;

/** One card in a `data-products` part. */
export const ProductCardSchema = z.strictObject({
  externalId: z.string().min(1),
  name: z.string().min(1),
  url: HttpUrlSchema,
  imageUrl: HttpUrlSchema.optional(),
  price: MoneySchema,
  originalPrice: MoneySchema.optional(),
  availability: AvailabilitySchema,
});
export type ProductCard = z.infer<typeof ProductCardSchema>;

export const ApiErrorCodeSchema = z.enum([
  'invalid_request',
  'invalid_token',
  'token_expired',
  'origin_not_allowed',
  'chat_unavailable',
  'conversation_not_found',
  'not_found',
  'payload_too_large',
  'rate_limited',
  'temporarily_unavailable',
  'internal_error',
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ApiErrorResponseSchema = z.strictObject({
  error: z.strictObject({ code: ApiErrorCodeSchema, message: z.string() }),
});
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;
