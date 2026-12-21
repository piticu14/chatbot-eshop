import { z } from 'zod';
import { AvailabilitySchema, HttpUrlSchema, MoneySchema } from './catalog.ts';
import { CustomerIdentitySchema } from './orders.ts';

/**
 * Public chat API (guide §5.4, B-03). Request objects drop unknown fields on purpose: a tenant or site
 * sent by the browser is never read. Identity comes only from the visitor token; the one exception is
 * a customer the shop signed with its site secret, checked once when the session starts (B-10).
 */

export const MAX_MESSAGE_LENGTH = 1000;

export const CreateSessionRequestSchema = z.object({
  siteKey: z.string().min(1).max(200),
  /** A solved Turnstile challenge, sent only after `challenge_required` (B-08). */
  challengeToken: z.string().min(1).max(2048).optional(),
  /** A customer signed in on the shop, signed by the shop (B-10). Rejected unless the signature holds. */
  customer: CustomerIdentitySchema.optional(),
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

/** How the assistant speaks (B-12). `neutral`: the default prompt, no extra line. */
export const ToneSchema = z.enum(['neutral', 'friendly', 'formal']);
export type Tone = z.infer<typeof ToneSchema>;

/**
 * Extra subjects the assistant may help with, besides products, orders and the shop's policies, such
 * as "care instructions" (B-12). Short labels only: they are the merchant's, but still data.
 */
export const TopicsSchema = z.array(z.string().trim().min(1).max(80)).max(10);

/** `sites.settings` (JSONB). Unknown keys are kept but ignored. */
export const SiteSettingsSchema = z.object({
  handover: PublicSiteSchema.shape.handover.default({}),
  tone: ToneSchema.optional(),
  topics: TopicsSchema.optional(),
  privacyUrl: HttpUrlSchema.optional(),
  /** The shop's home page, for the assistant's prompt (B-07). */
  shopUrl: HttpUrlSchema.optional(),
  /** The shop's order-lookup webhook (B-10); with the `orders` capability and a site secret. */
  orderLookupUrl: HttpUrlSchema.optional(),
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
  /** The shop's monthly budget is used up: no answers until the next month or a higher budget. */
  'budget_exhausted',
  /** Session creation: solve the challenge in `error.challenge` and send its token (B-08). */
  'challenge_required',
  /** The shop's signature on `init({ customer })` is missing, wrong or expired (B-10). */
  'customer_not_verified',
  /** Merchant API (B-12): no valid dashboard session. */
  'not_signed_in',
  /** Merchant API: the merchant has not created or joined a shop organisation yet. */
  'no_organization',
  /** Merchant API: the role may only look (members), or the request came from another site. */
  'forbidden',
  'internal_error',
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

/** What the widget needs to show a challenge. The site key is public. */
export const ChallengeSchema = z.strictObject({
  provider: z.literal('turnstile'),
  siteKey: z.string().min(1),
});
export type Challenge = z.infer<typeof ChallengeSchema>;

export const ApiErrorResponseSchema = z.strictObject({
  error: z.strictObject({
    code: ApiErrorCodeSchema,
    message: z.string(),
    challenge: ChallengeSchema.optional(),
  }),
});
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;
