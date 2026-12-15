import {
  type CanonicalPage,
  CanonicalPageSchema,
  type CanonicalProduct,
  JsonFeedProductSchema,
  type PushPage,
} from '@eshop-chat/contracts';
import { z } from 'zod';
import type { Connector } from '../connector.ts';
import { finalizeProduct, isIssue } from '../feed/product.ts';
import { cleanText, htmlToText } from '../feed/text.ts';
import { pageContentHash } from '../page.ts';
import { classifyPage } from '../page-kind.ts';

/** The shop sends items to the API itself (apps/api), so there is nothing to fetch here. */
export const pushConnector: Connector<Record<string, never>> = {
  manifest: {
    id: 'push',
    name: 'Push API',
    capabilities: ['catalog', 'content'],
    configSchema: z.strictObject({}),
    auth: 'api_key',
  },
};

interface PushMeta {
  language: string;
  now: Date;
}

/** Same cleaning as the JSON feed, so a product looks the same whichever way it arrives. */
export function productFromPush(
  input: unknown,
  meta: PushMeta,
): { product: CanonicalProduct } | { error: string } {
  const parsed = JsonFeedProductSchema.safeParse(input);
  if (!parsed.success) {
    return {
      error: parsed.error.issues
        .map((i) => `${i.path.join('.') || 'product'}: ${i.message}`)
        .join('; '),
    };
  }
  const p = parsed.data;
  const result = finalizeProduct(
    {
      ...p,
      name: cleanText(p.name),
      description: p.description === undefined ? undefined : htmlToText(p.description),
    },
    { language: meta.language, updatedAt: meta.now.toISOString() },
    0,
  );
  return isIssue(result) ? { error: result.message } : { product: result };
}

export function pageFromPush(externalId: string, input: PushPage, meta: PushMeta): CanonicalPage {
  const page = {
    externalId,
    url: input.url,
    title: input.title,
    kind: input.kind ?? classifyPage(input.url, input.title),
    text: input.text.trim(),
    language: meta.language,
  };
  return CanonicalPageSchema.parse({
    ...page,
    updatedAt: meta.now.toISOString(),
    contentHash: pageContentHash(page),
  });
}
