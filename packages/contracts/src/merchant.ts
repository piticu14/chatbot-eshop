import { z } from 'zod';
import { HttpUrlSchema } from './catalog.ts';
import { PublicSiteSchema, ToneSchema, TopicsSchema } from './chat.ts';

/**
 * Merchant API (B-12, ADR 0013): `/v1/merchant/*`, for the dashboard. The caller is a signed-in
 * merchant; the tenant comes from their active organisation, never from the request.
 */

/** Languages of the dashboard and of our e-mails to merchants. */
export const MERCHANT_LOCALES = ['cs', 'en'] as const;
export const MerchantLocaleSchema = z.enum(MERCHANT_LOCALES);
export type MerchantLocale = z.infer<typeof MerchantLocaleSchema>;

/** Languages a shop's assistant usually speaks (the widget has Czech/Slovak and English texts). */
export const SHOP_LOCALES = ['cs', 'sk', 'en', 'de', 'pl', 'hu'] as const;
export const ShopLocaleSchema = z.enum(SHOP_LOCALES);

export const MerchantRoleSchema = z.enum(['owner', 'admin', 'member']);
export type MerchantRole = z.infer<typeof MerchantRoleSchema>;

/**
 * A website origin as the browser sends it: scheme, host and port, nothing else. Plain http only
 * for local test pages.
 */
const ORIGIN =
  /^(?:https:\/\/[a-z0-9.-]+(?::\d{1,5})?|http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?)\/?$/;

export const OriginSchema = z
  .string()
  .trim()
  .max(200)
  .transform((value) => value.toLowerCase())
  .refine((value) => ORIGIN.test(value), {
    message: 'Only the address of the website, such as https://shop.example (no path)',
  })
  // As the browser sends it: no trailing slash and no default port.
  .transform((value) =>
    value
      .replace(/\/$/, '')
      .replace(/^(https:\/\/[^/]+):443$/, '$1')
      .replace(/^(http:\/\/[^/]+):80$/, '$1'),
  );

export const AllowedOriginsSchema = z
  .array(OriginSchema)
  .min(1)
  .max(10)
  .transform((origins) => [...new Set(origins)]);

export const MeResponseSchema = z.strictObject({
  user: z.strictObject({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    locale: MerchantLocaleSchema,
  }),
  /** The active organisation; null until the merchant has created or joined one. */
  organization: z
    .strictObject({
      id: z.string(),
      name: z.string(),
      role: MerchantRoleSchema,
      tenant: z.strictObject({
        plan: z.string(),
        status: z.enum(['active', 'suspended', 'closed']),
        monthlyBudgetUsd: z.number(),
        /** Days after the last message before a conversation is deleted (ADR 0014). */
        retentionDays: z.number().int(),
        /** Set when the owner deleted the shop: everything is deleted after this time. */
        deleteAfter: z.iso.datetime().nullable(),
      }),
    })
    .nullable(),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

/** Settings a merchant edits. Each field replaces the stored one; a missing field is kept. */
export const MerchantSiteSettingsSchema = z.strictObject({
  handover: PublicSiteSchema.shape.handover,
  privacyUrl: HttpUrlSchema.nullable(),
  shopUrl: HttpUrlSchema.nullable(),
  tone: ToneSchema,
  topics: TopicsSchema,
});
export type MerchantSiteSettings = z.infer<typeof MerchantSiteSettingsSchema>;

export const SiteSummarySchema = z.strictObject({
  id: z.string(),
  siteKey: z.string(),
  allowedOrigins: z.array(z.string()),
  defaultLocale: z.string(),
  createdAt: z.iso.datetime(),
});
export type SiteSummary = z.infer<typeof SiteSummarySchema>;

export const SiteDetailSchema = SiteSummarySchema.extend({
  settings: MerchantSiteSettingsSchema,
  capabilities: z.array(z.string()),
  hasSiteSecret: z.boolean(),
  orderLookupUrl: HttpUrlSchema.nullable(),
});
export type SiteDetail = z.infer<typeof SiteDetailSchema>;

export const SiteListResponseSchema = z.strictObject({ sites: z.array(SiteSummarySchema) });

export const CreateSiteRequestSchema = z.strictObject({
  allowedOrigins: AllowedOriginsSchema,
  defaultLocale: ShopLocaleSchema,
});
export type CreateSiteRequest = z.input<typeof CreateSiteRequestSchema>;

export const UpdateSiteRequestSchema = z.strictObject({
  allowedOrigins: AllowedOriginsSchema.optional(),
  defaultLocale: ShopLocaleSchema.optional(),
  settings: MerchantSiteSettingsSchema.partial().optional(),
});
export type UpdateSiteRequest = z.input<typeof UpdateSiteRequestSchema>;

/** What the merchant copies into the shop: the script tag and the CSP sources it needs. */
export const EmbedResponseSchema = z.strictObject({
  scriptTag: z.string(),
  csp: z.strictObject({
    scriptSrc: z.array(z.string()),
    connectSrc: z.array(z.string()),
    imgSrc: z.array(z.string()),
    frameSrc: z.array(z.string()),
  }),
});
export type EmbedResponse = z.infer<typeof EmbedResponseSchema>;

/** Data sources a merchant adds in the dashboard. Settings are checked by the connector. */
export const MERCHANT_CONNECTORS = ['feed', 'crawler'] as const;
export const CreateSourceRequestSchema = z.strictObject({
  connectorId: z.enum(MERCHANT_CONNECTORS),
  config: z.record(z.string(), z.unknown()),
  /** "30m", "6h" or "1d" (at least 15 minutes). */
  schedule: z.string().regex(/^[1-9]\d{0,3}[mhd]$/),
});
export type CreateSourceRequest = z.infer<typeof CreateSourceRequestSchema>;

export const DataSourceSchema = z.strictObject({
  id: z.string(),
  connectorId: z.string(),
  /** The feed or website address; never other settings, which may hold tokens. */
  url: z.string().nullable(),
  schedule: z.string().nullable(),
  nextSyncAt: z.iso.datetime().nullable(),
  lastSyncAt: z.iso.datetime().nullable(),
  lastStatus: z.enum(['ok', 'unchanged', 'held', 'failed']).nullable(),
  lastMessage: z.string().nullable(),
  items: z.number().int(),
});
export type DataSource = z.infer<typeof DataSourceSchema>;

export const DataSourceListResponseSchema = z.strictObject({
  sources: z.array(DataSourceSchema),
  /** Catalogue items waiting for the search index: the widget finds them soon after. */
  waitingForIndex: z.number().int(),
});

/** Shown once; we keep only a hash (API key) or an encrypted copy (site secret). */
export const SecretResponseSchema = z.strictObject({ secret: z.string() });
export const ReplaceSecretRequestSchema = z.strictObject({ replace: z.boolean().default(false) });

export const MerchantOrderLookupRequestSchema = z.strictObject({ url: HttpUrlSchema.nullable() });

export const FeedbackFilterSchema = z.enum(['up', 'down', 'any']);

export const ConversationListQuerySchema = z.object({
  siteId: z.string().optional(),
  feedback: FeedbackFilterSchema.optional(),
  /** `next` of the previous page. */
  before: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const ConversationSummarySchema = z.strictObject({
  id: z.string(),
  siteId: z.string(),
  locale: z.string(),
  startedAt: z.iso.datetime(),
  lastMessageAt: z.iso.datetime(),
  /** The shopper's first message, cut to 200 characters. */
  firstQuestion: z.string(),
  messages: z.number().int(),
  feedbackUp: z.number().int(),
  feedbackDown: z.number().int(),
  verifiedCustomer: z.boolean(),
});
export type ConversationSummary = z.infer<typeof ConversationSummarySchema>;

export const ConversationListResponseSchema = z.strictObject({
  conversations: z.array(ConversationSummarySchema),
  /** Pass as `before` for the next page; null on the last page. */
  next: z.string().nullable(),
});

export const ConversationMessageSchema = z.strictObject({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  status: z.enum(['pending', 'complete', 'cancelled', 'error']),
  feedback: z.enum(['up', 'down']).nullable(),
  createdAt: z.iso.datetime(),
});

export const ConversationDetailSchema = ConversationSummarySchema.extend({
  messageList: z.array(ConversationMessageSchema),
});
export type ConversationDetail = z.infer<typeof ConversationDetailSchema>;

export const UsageResponseSchema = z.strictObject({
  month: z.strictObject({
    /** First day of the month (UTC), `YYYY-MM-DD`. */
    start: z.iso.date(),
    spentUsd: z.number(),
    budgetUsd: z.number(),
  }),
  /** The last 31 days with activity, newest first; all sites together unless `siteId` is given. */
  days: z.array(
    z.strictObject({
      date: z.iso.date(),
      conversations: z.number().int(),
      answers: z.number().int(),
      costUsd: z.number(),
    }),
  ),
});
export type UsageResponse = z.infer<typeof UsageResponseSchema>;

/** Conversation retention a merchant may choose (data-protection §5, ADR 0014). */
export const RETENTION_DAY_CHOICES = [30, 60, 90, 180] as const;
export const RetentionRequestSchema = z.strictObject({
  days: z.number().int().min(30).max(180),
});
export type RetentionRequest = z.infer<typeof RetentionRequestSchema>;

/** The owner types the shop's name to delete it. */
export const ShopDeletionRequestSchema = z.strictObject({
  confirmName: z.string().min(1).max(200),
});
export type ShopDeletionRequest = z.infer<typeof ShopDeletionRequestSchema>;

export const ShopDeletionResponseSchema = z.strictObject({
  deleteAfter: z.iso.datetime(),
});
export type ShopDeletionResponse = z.infer<typeof ShopDeletionResponseSchema>;
