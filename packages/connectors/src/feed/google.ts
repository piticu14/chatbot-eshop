import { Readable } from 'node:stream';
import type { Availability, CanonicalProduct } from '@eshop-chat/contracts';
import { parse as parseCsv } from 'csv-parse';
import { finalizeProduct, isIssue, parsePrice } from './product.ts';
import { cleanText, decodeText, htmlToText } from './text.ts';
import { type FeedIssue, FeedParseError, type FeedParseOptions, type FeedSource } from './types.ts';
import { readXmlItems } from './xml.ts';

/** A Google Merchant product as attribute name → values (XML elements or TSV columns). */
interface GoogleRecord {
  values: Map<string, string[]>;
  details: Record<string, string>[];
  position: number;
}

const AVAILABILITY: Record<string, Availability> = {
  in_stock: 'in_stock',
  'in stock': 'in_stock',
  out_of_stock: 'out_of_stock',
  'out of stock': 'out_of_stock',
  preorder: 'preorder',
  // Orderable now, ships later: not "in stock" for a shopper asking about availability.
  backorder: 'out_of_stock',
};

/** Attributes copied into `attributes` under their Google names. */
const ATTRIBUTE_FIELDS = ['color', 'size', 'gender', 'age_group', 'material', 'pattern'] as const;

const get = (r: GoogleRecord, name: string) =>
  r.values
    .get(name)
    ?.find((v) => v.trim().length > 0)
    ?.trim();

function mapRecord(r: GoogleRecord, opts: FeedParseOptions): CanonicalProduct | FeedIssue {
  const externalId = get(r, 'id');
  const at = { position: r.position, ...(externalId ? { itemId: externalId } : {}) };
  for (const field of ['id', 'title', 'link', 'price']) {
    if (get(r, field) === undefined) {
      return { code: 'missing_field', message: `${field} is missing`, ...at };
    }
  }
  const regular = parsePrice(get(r, 'price'));
  if (regular === undefined) {
    return { code: 'invalid_value', message: `price "${get(r, 'price')}" is not a price`, ...at };
  }
  const saleRaw = get(r, 'sale_price');
  const sale = saleRaw === undefined ? undefined : parsePrice(saleRaw);
  if (saleRaw !== undefined && sale === undefined) {
    return { code: 'invalid_value', message: `sale_price "${saleRaw}" is not a price`, ...at };
  }
  const money = (p: { amount: number; currency?: string }) => ({
    amount: p.amount,
    currency: p.currency ?? opts.currency ?? 'CZK',
    vatIncluded: true,
  });

  const availabilityRaw = get(r, 'availability')?.toLowerCase();
  const availability = availabilityRaw ? (AVAILABILITY[availabilityRaw] ?? 'unknown') : 'unknown';
  const availableFrom =
    availability === 'preorder' ? get(r, 'availability_date')?.slice(0, 10) : undefined;

  const attributes: Record<string, string> = {};
  for (const f of ATTRIBUTE_FIELDS) {
    const v = cleanText(get(r, f));
    if (v) attributes[f] = v;
  }
  for (const d of r.details) {
    const name = cleanText(d.attribute_name);
    const value = cleanText(d.attribute_value);
    if (name && value) attributes[name] = value;
  }
  const productType = get(r, 'product_type');
  const googleCategory = get(r, 'google_product_category');
  const path =
    productType ?? (googleCategory && !/^\d+$/.test(googleCategory) ? googleCategory : '');
  const description = get(r, 'description');

  return finalizeProduct(
    {
      externalId,
      groupId: get(r, 'item_group_id'),
      sku: get(r, 'mpn'),
      ean: get(r, 'gtin'),
      name: cleanText(get(r, 'title')),
      description: description === undefined ? undefined : htmlToText(description),
      url: get(r, 'link'),
      imageUrl: get(r, 'image_link'),
      price: money(sale ?? regular),
      originalPrice: sale ? money(regular) : undefined,
      availability,
      availableFrom:
        availableFrom && /^\d{4}-\d{2}-\d{2}$/.test(availableFrom) ? availableFrom : undefined,
      brand: cleanText(get(r, 'brand')),
      categoryPath: path
        .split('>')
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
      attributes,
    },
    opts,
    r.position,
  );
}

/** Google Merchant XML (RSS 2.0 `item` or Atom `entry`, `g:` namespace). Streams. */
export async function* parseGoogleXmlFeed(
  source: FeedSource,
  opts: FeedParseOptions,
): AsyncGenerator<CanonicalProduct> {
  for await (const item of readXmlItems(
    source,
    { root: new Set(['rss', 'feed']), item: new Set(['item', 'entry']) },
    opts.signal,
  )) {
    const values = new Map(item.fields);
    const r = mapRecord(
      { values, details: item.groups.get('product_detail') ?? [], position: item.position },
      opts,
    );
    if (isIssue(r)) opts.onIssue?.(r);
    else yield r;
  }
}

export interface DelimitedOptions {
  delimiter: string;
  /** Text encoding (default UTF-8; a BOM is detected). */
  encoding?: string;
  /**
   * Header names that must exist; each entry lists accepted spellings. A missing one means this is
   * not the expected file (e.g. an HTML error page) and throws FeedParseError.
   */
  requiredColumns?: readonly (readonly string[])[];
}

/**
 * Streams records of a delimited text file with a header row. Rows with a wrong column count are
 * reported and skipped; a structurally broken file throws FeedParseError.
 */
export async function* readDelimited(
  source: FeedSource,
  delim: DelimitedOptions,
  opts: Pick<FeedParseOptions, 'onIssue' | 'signal'>,
): AsyncGenerator<{ record: Record<string, string>; position: number }> {
  let position = 0;
  const parser = Readable.from(
    decodeText(source, {
      xml: false,
      ...(delim.encoding ? { encoding: delim.encoding } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    }),
  ).pipe(
    parseCsv({
      delimiter: delim.delimiter,
      columns: (header: string[]) => {
        const names = header.map((h) => h.trim());
        for (const spellings of delim.requiredColumns ?? []) {
          if (!spellings.some((s) => names.includes(s))) {
            throw new Error(`required column "${spellings[0]}" is missing in the header`);
          }
        }
        return names;
      },
      bom: true,
      relax_quotes: true,
      skip_empty_lines: true,
      skip_records_with_error: true,
      on_skip: (err) => {
        opts.onIssue?.({
          code: 'invalid_record',
          message: err?.message ?? 'unreadable record',
          ...(typeof err?.lines === 'number' ? { position: err.lines } : {}),
        });
        return undefined;
      },
    }),
  );
  try {
    for await (const record of parser as AsyncIterable<Record<string, string>>) {
      yield { record, position: ++position };
    }
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    if (err instanceof RangeError) {
      throw new FeedParseError(`Unsupported feed encoding: ${err.message}`, position, {
        cause: err,
      });
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new FeedParseError(`Malformed delimited feed: ${msg}`, position, { cause: err });
  }
}

/** Google Merchant TSV (header row of attribute names, optional `g:` prefix). Streams. */
export async function* parseGoogleTsvFeed(
  source: FeedSource,
  opts: FeedParseOptions & { encoding?: string },
): AsyncGenerator<CanonicalProduct> {
  const delim = {
    delimiter: '\t',
    requiredColumns: ['id', 'title', 'link', 'price'].map((c) => [c, `g:${c}`]),
    ...(opts.encoding ? { encoding: opts.encoding } : {}),
  };
  for await (const { record, position } of readDelimited(source, delim, opts)) {
    const values = new Map<string, string[]>();
    for (const [k, v] of Object.entries(record)) values.set(k.replace(/^g:/, ''), [v]);
    const r = mapRecord({ values, details: [], position }, opts);
    if (isIssue(r)) opts.onIssue?.(r);
    else yield r;
  }
}
