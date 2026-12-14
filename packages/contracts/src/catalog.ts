import { z } from 'zod';

/**
 * Canonical models (guide v2 §5.1, stack doc §5.6.3). Every connector maps its source into these;
 * the agent, retrieval and widget only ever see canonical data. Versioned with this package.
 */

/** Only http(s) links: shop data is untrusted and links are rendered in the widget. */
export const HttpUrlSchema = z.url({ protocol: /^https?$/ });

export const AvailabilitySchema = z.enum(['in_stock', 'out_of_stock', 'preorder', 'unknown']);
export type Availability = z.infer<typeof AvailabilitySchema>;

export const MoneySchema = z.strictObject({
  amount: z.number().finite().nonnegative(),
  /** ISO 4217 code, e.g. "CZK", "EUR". */
  currency: z.string().regex(/^[A-Z]{3}$/),
  vatIncluded: z.boolean(),
});
export type Money = z.infer<typeof MoneySchema>;

export const CONTENT_HASH_PATTERN = /^sha256:[a-f0-9]{64}$/;
const ContentHashSchema = z.string().regex(CONTENT_HASH_PATTERN);
const LanguageSchema = z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'BCP 47 language, e.g. "cs"');

/** A variant inside a product, for sources that nest variants (e.g. platform APIs). */
export const CanonicalVariantSchema = z.strictObject({
  externalId: z.string().min(1).max(200),
  sku: z.string().min(1).optional(),
  ean: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  url: HttpUrlSchema.optional(),
  price: MoneySchema.optional(),
  availability: AvailabilitySchema.optional(),
  attributes: z.record(z.string(), z.string()).optional(),
});
export type CanonicalVariant = z.infer<typeof CanonicalVariantSchema>;

export const CanonicalProductSchema = z.strictObject({
  /** ID in the shop (feed ITEM_ID / g:id, platform ID). Unique per site. */
  externalId: z.string().min(1).max(200),
  /**
   * Variant group (Heureka ITEMGROUP_ID, Google item_group_id). Feeds list each variant as its own
   * item; grouping happens downstream (ADR: S-03 decision A1).
   */
  groupId: z.string().min(1).max(200).optional(),
  sku: z.string().min(1).optional(),
  ean: z.string().min(1).optional(),
  name: z.string().min(1).max(500),
  /** Plain text, HTML stripped, whitespace collapsed. */
  description: z.string().optional(),
  url: HttpUrlSchema,
  imageUrl: HttpUrlSchema.optional(),
  price: MoneySchema,
  /** Regular price when `price` is a sale price. */
  originalPrice: MoneySchema.optional(),
  availability: AvailabilitySchema,
  /** Days until dispatch when not in stock (Heureka DELIVERY_DATE > 0). */
  deliveryDays: z.int().nonnegative().optional(),
  /** Release date of a pre-order (YYYY-MM-DD). */
  availableFrom: z.iso.date().optional(),
  brand: z.string().min(1).optional(),
  /** E.g. ["Sport", "Běh", "Běžecké boty"]. */
  categoryPath: z.array(z.string().min(1)).optional(),
  /** Size, colour, material … (Heureka PARAM, Google color/size/material/product_detail). */
  attributes: z.record(z.string(), z.string()).optional(),
  variants: z.array(CanonicalVariantSchema).optional(),
  language: LanguageSchema,
  updatedAt: z.iso.datetime({ offset: true }),
  /** sha256 of the normalised fields (excluding updatedAt), "sha256:<hex>". */
  contentHash: ContentHashSchema,
});
export type CanonicalProduct = z.infer<typeof CanonicalProductSchema>;

export const PAGE_KINDS = [
  'shipping',
  'returns',
  'payment',
  'contact',
  'faq',
  'terms',
  'other',
] as const;
export const PageKindSchema = z.enum(PAGE_KINDS);

export const CanonicalPageSchema = z.strictObject({
  externalId: z.string().min(1).max(500),
  url: HttpUrlSchema,
  title: z.string().min(1),
  kind: PageKindSchema,
  text: z.string(),
  headingPath: z.array(z.string()).optional(),
  language: LanguageSchema,
  updatedAt: z.iso.datetime({ offset: true }),
  contentHash: ContentHashSchema,
});
export type CanonicalPage = z.infer<typeof CanonicalPageSchema>;

export const OrderStatusSchema = z.enum([
  'received',
  'processing',
  'shipped',
  'delivered',
  'cancelled',
  'returned',
  'unknown',
]);

/**
 * What an order lookup may return to the agent. Strict on purpose: no prices, no addresses, no
 * customer data (data minimisation, ADR 0004). Extra fields are rejected, not passed through.
 */
export const CanonicalOrderSchema = z.strictObject({
  number: z.string().min(1).max(100),
  status: OrderStatusSchema,
  statusText: z.string().optional(),
  carrier: z.string().optional(),
  trackingUrl: HttpUrlSchema.optional(),
  expectedDelivery: z.iso.date().optional(),
  items: z
    .array(z.strictObject({ name: z.string().min(1), quantity: z.int().positive() }))
    .optional(),
});
export type CanonicalOrder = z.infer<typeof CanonicalOrderSchema>;
