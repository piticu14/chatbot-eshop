import type { CanonicalProduct } from '@eshop-chat/contracts';
import { finalizeProduct, isIssue, parsePrice } from './product.ts';
import { cleanText, htmlToText } from './text.ts';
import type { FeedIssue, FeedParseOptions, FeedSource } from './types.ts';
import { first, readXmlItems, type XmlItem } from './xml.ts';

/** First CATEGORYTEXT segment that only names the comparison site ("Heureka.cz | Sport | …"). */
const PORTAL_ROOT = /^(heureka|zbo[zž][ií])\.(cz|sk)$/i;

/**
 * Heureka DELIVERY_DATE (and Zboží): 0 = in stock, n = days to dispatch,
 * YYYY-MM-DD = pre-order, empty or -1 (Zboží) = unknown.
 */
export function mapDeliveryDate(
  raw: string | undefined,
): Pick<CanonicalProduct, 'availability' | 'deliveryDays' | 'availableFrom'> {
  const v = raw?.trim() ?? '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return { availability: 'preorder', availableFrom: v };
  if (/^\d+$/.test(v)) {
    const days = Number(v);
    return days === 0
      ? { availability: 'in_stock' }
      : { availability: 'out_of_stock', deliveryDays: days };
  }
  return { availability: 'unknown' };
}

function mapItem(item: XmlItem, opts: FeedParseOptions): CanonicalProduct | FeedIssue {
  const externalId = first(item, 'ITEM_ID');
  const at = { position: item.position, ...(externalId ? { itemId: externalId } : {}) };
  for (const [field, value] of [
    ['ITEM_ID', externalId],
    ['PRODUCTNAME', first(item, 'PRODUCTNAME', 'PRODUCT')],
    ['URL', first(item, 'URL')],
    ['PRICE_VAT', first(item, 'PRICE_VAT')],
  ] as const) {
    if (value === undefined)
      return { code: 'missing_field', message: `${field} is missing`, ...at };
  }
  const priceRaw = first(item, 'PRICE_VAT');
  const price = parsePrice(priceRaw);
  if (price === undefined) {
    return { code: 'invalid_value', message: `PRICE_VAT "${priceRaw}" is not a price`, ...at };
  }

  const attributes: Record<string, string> = {};
  for (const p of item.groups.get('PARAM') ?? []) {
    const name = cleanText(p.PARAM_NAME);
    const val = cleanText(p.VAL);
    if (name && val) attributes[name] = attributes[name] ? `${attributes[name]}, ${val}` : val;
  }
  const segments = (first(item, 'CATEGORYTEXT') ?? '')
    .split('|')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (segments[0] !== undefined && PORTAL_ROOT.test(segments[0])) segments.shift();
  const description = first(item, 'DESCRIPTION');

  return finalizeProduct(
    {
      externalId,
      groupId: first(item, 'ITEMGROUP_ID'),
      ean: first(item, 'EAN'),
      name: cleanText(first(item, 'PRODUCTNAME', 'PRODUCT')),
      description: description === undefined ? undefined : htmlToText(description),
      url: first(item, 'URL'),
      imageUrl: first(item, 'IMGURL'),
      price: { amount: price.amount, currency: opts.currency ?? 'CZK', vatIncluded: true },
      ...mapDeliveryDate(first(item, 'DELIVERY_DATE')),
      brand: cleanText(first(item, 'MANUFACTURER')),
      categoryPath: segments,
      attributes,
    },
    opts,
    item.position,
  );
}

/**
 * Heureka.cz/.sk and Zboží.cz XML feeds (SHOP/SHOPITEM). Streams; one product per SHOPITEM
 * (variants share `groupId`). Invalid items are reported through `onIssue` and skipped.
 */
export async function* parseHeurekaFeed(
  source: FeedSource,
  opts: FeedParseOptions,
): AsyncGenerator<CanonicalProduct> {
  for await (const item of readXmlItems(
    source,
    { root: new Set(['SHOP']), item: new Set(['SHOPITEM']) },
    opts.signal,
  )) {
    const r = mapItem(item, opts);
    if (isIssue(r)) opts.onIssue?.(r);
    else yield r;
  }
}

/** Zboží.cz uses the same structure in its own namespace; the parser ignores namespaces. */
export const parseZboziFeed = parseHeurekaFeed;
