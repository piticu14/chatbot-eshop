import type { Availability, CanonicalPage, CanonicalVariant } from '@eshop-chat/contracts';

type PageKind = CanonicalPage['kind'];

/**
 * What the index stores per catalogue item, built from the database rows. Shop text is data: it is
 * embedded and returned as-is, never interpreted.
 */
export interface ProductInput {
  /** Database row ID (`prod_…`). */
  id: string;
  externalId: string;
  groupId: string | null;
  sku: string | null;
  ean: string | null;
  name: string;
  description: string | null;
  url: string;
  language: string;
  priceAmount: number;
  priceCurrency: string;
  availability: Availability;
  brand: string | null;
  categoryPath: string[] | null;
  attributes: Record<string, string> | null;
  variants: CanonicalVariant[] | null;
}

export interface PageInput {
  /** Database row ID (`page_…`). */
  id: string;
  externalId: string;
  url: string;
  title: string;
  kind: PageKind;
  text: string;
  headingPath: string[] | null;
  language: string;
}

export type IndexItem =
  | { type: 'product'; itemId: string; chunks: string[]; payload: ProductPayload }
  | { type: 'page'; itemId: string; chunks: string[]; payload: PagePayload };

interface CommonPayload {
  external_id: string;
  url: string;
  title: string;
  language: string;
}

export interface ProductPayload extends CommonPayload {
  /** Product key: variants of one product share it (feed ITEMGROUP_ID / item_group_id). */
  product_key: string;
  availability: Availability;
  price_amount: number;
  price_currency: string;
  brand?: string;
  category_path?: string[];
}

export interface PagePayload extends CommonPayload {
  page_kind: PageKind;
}

export function productItem(p: ProductInput): IndexItem {
  const lines = [
    p.name,
    p.brand,
    p.categoryPath?.join(' > '),
    ...Object.entries(p.attributes ?? {}).map(([k, v]) => `${k}: ${v}`),
    // Shoppers type codes; many feeds have no SKU, and the item ID is the code the shop shows.
    [...new Set([p.sku, p.externalId, p.groupId].filter(Boolean))].join(' '),
    p.ean && `EAN ${p.ean}`,
    ...(p.variants ?? []).map((v) =>
      [v.name, v.sku, ...Object.entries(v.attributes ?? {}).map(([k, x]) => `${k}: ${x}`)]
        .filter(Boolean)
        .join(', '),
    ),
    p.description,
  ];
  const text = clip(lines.filter((l): l is string => !!l?.trim()).join('\n'), PRODUCT_MAX_CHARS);
  return {
    type: 'product',
    itemId: p.id,
    chunks: [text],
    payload: {
      external_id: p.externalId,
      url: p.url,
      title: p.name,
      language: p.language,
      product_key: p.groupId ?? p.externalId,
      availability: p.availability,
      price_amount: p.priceAmount,
      price_currency: p.priceCurrency,
      ...(p.brand ? { brand: p.brand } : {}),
      ...(p.categoryPath?.length ? { category_path: p.categoryPath } : {}),
    },
  };
}

/** A product is one point. Long descriptions are cut: the start says what the product is. */
const PRODUCT_MAX_CHARS = 4000;
/** Track A used 1,024 characters with 50 overlap; we split at headings first. */
export const CHUNK_CHARS = 1000;
const OVERLAP_CHARS = 100;

export function pageItem(p: PageInput): IndexItem {
  const chunks = chunkPage(p.title, p.text, p.headingPath ?? []);
  return {
    type: 'page',
    itemId: p.id,
    chunks: chunks.length > 0 ? chunks : [p.title],
    payload: {
      external_id: p.externalId,
      url: p.url,
      title: p.title,
      language: p.language,
      page_kind: p.kind,
    },
  };
}

/**
 * Splits page text (crawler output: `#` headings, blank lines between blocks) into sections at
 * headings, then packs each section's blocks into chunks of about 1,000 characters. Every chunk starts
 * with the page title and its heading path, so it still makes sense on its own.
 */
export function chunkPage(title: string, text: string, headingPath: string[]): string[] {
  const chunks: string[] = [];
  /** Headings in the text, outermost first. A new heading closes those at its level or deeper. */
  const stack: { level: number; text: string }[] = [];
  let blocks: string[] = [];

  const flush = () => {
    const path = [...headingPath, ...stack.map((h) => h.text)];
    const context = [title, ...path.filter((h) => h !== title)].join(' › ');
    for (const body of pack(blocks)) chunks.push(`${context}\n\n${body}`);
    blocks = [];
  };

  for (const raw of text.split(/\n{2,}/)) {
    const block = raw.trim();
    if (!block) continue;
    const heading = /^(#{1,6})\s+(.+)$/.exec(block);
    if (heading?.[1] && heading[2] && !block.includes('\n')) {
      flush();
      const level = heading[1].length;
      while ((stack.at(-1)?.level ?? 0) >= level) stack.pop();
      stack.push({ level, text: heading[2] });
      continue;
    }
    blocks.push(block);
  }
  flush();
  return chunks;
}

/** Packs blocks up to CHUNK_CHARS; a longer block is cut at sentence ends, with a small overlap. */
function pack(blocks: string[]): string[] {
  const out: string[] = [];
  let current = '';
  for (const block of blocks.flatMap(splitLong)) {
    if (current && current.length + 2 + block.length > CHUNK_CHARS) {
      out.push(current);
      current = '';
    }
    current = current ? `${current}\n\n${block}` : block;
  }
  if (current) out.push(current);
  return out;
}

function splitLong(block: string): string[] {
  if (block.length <= CHUNK_CHARS) return [block];
  const parts: string[] = [];
  let start = 0;
  while (start < block.length) {
    let end = Math.min(start + CHUNK_CHARS, block.length);
    if (end < block.length) {
      const cut = Math.max(
        block.lastIndexOf('. ', end),
        block.lastIndexOf('\n', end),
        block.lastIndexOf('; ', end),
      );
      if (cut > start + CHUNK_CHARS / 2) end = cut + 1;
    }
    parts.push(block.slice(start, end).trim());
    if (end >= block.length) break;
    start = Math.max(end - OVERLAP_CHARS, start + 1);
  }
  return parts.filter(Boolean);
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max);
}
