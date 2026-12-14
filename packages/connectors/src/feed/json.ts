import { type CanonicalProduct, JsonFeedProductSchema } from '@eshop-chat/contracts';
import { finalizeProduct, isIssue } from './product.ts';
import { cleanText, decodeText, htmlToText, lines } from './text.ts';
import { FeedParseError, type FeedParseOptions, type FeedSource } from './types.ts';

/**
 * Our JSON feed: NDJSON, one product object per line (JsonFeedProductSchema), UTF-8.
 * Blank lines are ignored; a line with invalid JSON or an invalid product is reported and skipped.
 */
export async function* parseJsonFeed(
  source: FeedSource,
  opts: FeedParseOptions,
): AsyncGenerator<CanonicalProduct> {
  const text = decodeText(source, { xml: false, ...(opts.signal ? { signal: opts.signal } : {}) });
  let seenContent = false;
  for await (const [line, n] of lines(text)) {
    if (line.trim().length === 0) continue;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch (err) {
      if (!seenContent) {
        // Not an NDJSON feed at all (HTML error page, wrong URL): fail instead of "0 products".
        throw new FeedParseError(`Not an NDJSON feed: line ${n} is not JSON`, 0, { cause: err });
      }
      opts.onIssue?.({
        code: 'invalid_json',
        message: err instanceof Error ? err.message : 'invalid JSON',
        position: n,
      });
      continue;
    }
    seenContent = true;
    const parsed = JsonFeedProductSchema.safeParse(json);
    if (!parsed.success) {
      const id = (json as { externalId?: unknown } | null)?.externalId;
      opts.onIssue?.({
        code: 'invalid_item',
        message: parsed.error.issues
          .map((i) => `${i.path.join('.') || '(item)'}: ${i.message}`)
          .join('; '),
        position: n,
        ...(typeof id === 'string' ? { itemId: id } : {}),
      });
      continue;
    }
    const p = parsed.data;
    const r = finalizeProduct(
      {
        ...p,
        name: cleanText(p.name),
        description: p.description === undefined ? undefined : htmlToText(p.description),
      },
      opts,
      n,
    );
    if (isIssue(r)) opts.onIssue?.(r);
    else yield r;
  }
}
