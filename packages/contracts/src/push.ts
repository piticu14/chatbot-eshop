import { z } from 'zod';
import { CanonicalPageSchema, PageKindSchema } from './catalog.ts';
import { JsonFeedProductSchema } from './feeds.ts';

/** Push API (guide B-05). Authenticated with the site's secret key, `sk_live_…`, server to server. */

export const MAX_PUSH_BATCH = 500;

/** `PUT /v1/catalog/products/{externalId}`: the ID comes from the URL. */
export const PushProductSchema = JsonFeedProductSchema.omit({ externalId: true });

/** `POST /v1/catalog/products:batch`. Items are checked one by one, so one bad item fails alone. */
export const PushBatchRequestSchema = z.strictObject({
  products: z.array(z.unknown()).min(1).max(MAX_PUSH_BATCH),
});

/** `PUT /v1/content/{externalId}`. `text` is Markdown or plain text, not HTML. */
export const PushPageSchema = CanonicalPageSchema.pick({ url: true, title: true }).extend({
  text: z.string().min(1).max(500_000),
  /** Default: recognised from the title and URL. */
  kind: PageKindSchema.optional(),
});
export type PushPage = z.infer<typeof PushPageSchema>;

export const PushResultSchema = z.strictObject({
  status: z.enum(['added', 'changed', 'unchanged']),
});
export type PushResult = z.infer<typeof PushResultSchema>;

export const PushBatchResponseSchema = z.strictObject({
  added: z.int(),
  changed: z.int(),
  unchanged: z.int(),
  errors: z.array(
    z.strictObject({
      /** Position in the request, from 0. */
      index: z.int(),
      externalId: z.string().optional(),
      message: z.string(),
    }),
  ),
});
export type PushBatchResponse = z.infer<typeof PushBatchResponseSchema>;
