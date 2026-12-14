import {
  type Availability,
  type CanonicalProduct,
  type CsvFeedConfigInput,
  CsvFeedConfigSchema,
} from '@eshop-chat/contracts';
import { readDelimited } from './google.ts';
import { finalizeProduct, isIssue, parsePrice } from './product.ts';
import { cleanText, htmlToText } from './text.ts';
import type { FeedIssue, FeedParseOptions, FeedSource } from './types.ts';

/** Built-in availability values (compared in lower case). Numbers mean days to dispatch. */
const DEFAULT_AVAILABILITY: Record<string, Availability> = {
  in_stock: 'in_stock',
  'in stock': 'in_stock',
  instock: 'in_stock',
  skladem: 'in_stock',
  'na skladě': 'in_stock',
  ano: 'in_stock',
  yes: 'in_stock',
  true: 'in_stock',
  out_of_stock: 'out_of_stock',
  'out of stock': 'out_of_stock',
  vyprodáno: 'out_of_stock',
  'není skladem': 'out_of_stock',
  ne: 'out_of_stock',
  no: 'out_of_stock',
  false: 'out_of_stock',
  preorder: 'preorder',
  předobjednávka: 'preorder',
};

/**
 * CSV product feed with a configurable column mapping (header row required). Streams; one product
 * per row. Rows that cannot be mapped are reported through `onIssue` and skipped.
 */
export async function* parseCsvFeed(
  source: FeedSource,
  config: CsvFeedConfigInput,
  opts: FeedParseOptions,
): AsyncGenerator<CanonicalProduct> {
  const cfg = CsvFeedConfigSchema.parse(config);
  const availabilityMap = { ...DEFAULT_AVAILABILITY, ...cfg.availabilityValues };
  const { externalId, name, url, price } = cfg.columns;
  const delim = {
    delimiter: cfg.delimiter,
    requiredColumns: [externalId, name, url, price].map((c) => [c]),
    ...(cfg.encoding ? { encoding: cfg.encoding } : {}),
  };

  for await (const { record, position } of readDelimited(source, delim, opts)) {
    const col = (name: string | undefined) =>
      name === undefined ? undefined : cleanText(record[name]);
    const externalId = col(cfg.columns.externalId);
    const at = { position, ...(externalId ? { itemId: externalId } : {}) };

    const required = { externalId, name: col(cfg.columns.name), url: col(cfg.columns.url) };
    const missing = Object.entries(required).find(([, v]) => v === undefined);
    const priceRaw = col(cfg.columns.price);
    const price = parsePrice(priceRaw);
    const originalRaw = col(cfg.columns.originalPrice);
    const original = parsePrice(originalRaw);

    let result: CanonicalProduct | FeedIssue;
    if (missing) {
      result = { code: 'missing_field', message: `column for ${missing[0]} is empty`, ...at };
    } else if (price === undefined) {
      result = {
        code: 'invalid_value',
        message: `price "${priceRaw ?? ''}" is not a price`,
        ...at,
      };
    } else if (originalRaw !== undefined && original === undefined) {
      result = {
        code: 'invalid_value',
        message: `original price "${originalRaw}" is not a price`,
        ...at,
      };
    } else {
      const money = (p: { amount: number; currency?: string }) => ({
        amount: p.amount,
        currency: p.currency ?? opts.currency ?? 'CZK',
        vatIncluded: cfg.vatIncluded,
      });
      const availabilityRaw = col(cfg.columns.availability)?.toLowerCase();
      let stock: Pick<CanonicalProduct, 'availability' | 'deliveryDays'> = {
        availability: 'unknown',
      };
      if (availabilityRaw !== undefined && /^\d+$/.test(availabilityRaw)) {
        const days = Number(availabilityRaw);
        stock =
          days === 0
            ? { availability: 'in_stock' }
            : { availability: 'out_of_stock', deliveryDays: days };
      } else if (availabilityRaw !== undefined) {
        stock = { availability: availabilityMap[availabilityRaw] ?? 'unknown' };
      }
      const attributes: Record<string, string> = {};
      for (const [name, column] of Object.entries(cfg.attributes)) {
        const v = col(column);
        if (v) attributes[name] = v;
      }
      const description = record[cfg.columns.description ?? ''];
      result = finalizeProduct(
        {
          ...required,
          groupId: col(cfg.columns.groupId),
          sku: col(cfg.columns.sku),
          ean: col(cfg.columns.ean),
          description: description === undefined ? undefined : htmlToText(description),
          imageUrl: col(cfg.columns.imageUrl),
          price: money(price),
          originalPrice: original ? money(original) : undefined,
          ...stock,
          brand: col(cfg.columns.brand),
          categoryPath: (col(cfg.columns.category) ?? '')
            .split(cfg.categorySeparator)
            .map((s) => s.trim())
            .filter((s) => s.length > 0),
          attributes,
        },
        opts,
        position,
      );
    }
    if (isIssue(result)) opts.onIssue?.(result);
    else yield result;
  }
}
