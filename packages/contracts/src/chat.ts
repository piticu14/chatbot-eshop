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

/** What the widget may show about the shop. Everything here is public. */
export const PublicSiteSchema = z.strictObject({
  shopName: z.string(),
  locale: z.string(),
  handover: z.strictObject({
    email: z.email().optional(),
    phone: z.string().max(50).optional(),
    openingHours: z.string().max(200).optional(),
  }),
  privacyUrl: HttpUrlSchema.optional(),
});
export type PublicSite = z.infer<typeof PublicSiteSchema>;

/** The part of `sites.settings` the API reads so far. Unknown keys belong to later steps (B-12). */
export const SiteSettingsSchema = z.object({
  handover: PublicSiteSchema.shape.handover.default({}),
  privacyUrl: HttpUrlSchema.optional(),
  /** The shop's home page, for the assistant's prompt (B-07). */
  shopUrl: HttpUrlSchema.optional(),
});

export const SessionResponseSchema = z.strictObject({
  token: z.string(),
  /** Call `/v1/chat/sessions/refresh` before this time; an expired token needs a new session. */
  expiresAt: z.iso.datetime(),
  site: PublicSiteSchema,
});
export type SessionResponse = z.infer<typeof SessionResponseSchema>;

export const SendMessageRequestSchema = z.object({
  /** Omit to start a conversation. The ID comes back in the stream's `start` part. */
  conversationId: z.string().min(1).max(100).optional(),
  text: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
});
export type SendMessageRequest = z.infer<typeof SendMessageRequestSchema>;

/** Thumbs up or down for an answer; `null` takes it back. */
export const FeedbackRequestSchema = z.object({ feedback: z.enum(['up', 'down']).nullable() });
export type FeedbackRequest = z.infer<typeof FeedbackRequestSchema>;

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
  'invalid_api_key',
  'shop_inactive',
  'token_expired',
  'origin_not_allowed',
  'chat_unavailable',
  'conversation_not_found',
  'message_not_found',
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
