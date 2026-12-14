import type { CanonicalProduct, Money } from '@eshop-chat/contracts';
import { assertShopUrl, docLanguage, type SyncDoc } from './doc.ts';

/**
 * Product cards (guide A-03). Feeds list each variant (size) as its own item; a card covers the
 * whole product (one `groupId`) so one product = one document = one chunk.
 */
export interface ProductGroup {
  key: string;
  items: CanonicalProduct[];
}

export function groupProducts(products: Iterable<CanonicalProduct>): ProductGroup[] {
  const groups = new Map<string, CanonicalProduct[]>();
  for (const p of products) {
    const key = p.groupId ?? p.externalId;
    const list = groups.get(key);
    if (list) list.push(p);
    else groups.set(key, [p]);
  }
  return [...groups].map(([key, items]) => ({ key, items }));
}

export function formatMoney(m: Money): string {
  const amount = Number.isInteger(m.amount)
    ? String(m.amount)
    : m.amount.toFixed(2).replace('.', ',');
  const unit = m.currency === 'CZK' ? 'Kč' : m.currency;
  return `${amount} ${unit}${m.vatIncluded ? '' : ' bez DPH'}`;
}

export function availabilityText(p: CanonicalProduct): string {
  switch (p.availability) {
    case 'in_stock':
      return 'skladem';
    case 'out_of_stock':
      return p.deliveryDays !== undefined
        ? `není skladem, odeslání do ${p.deliveryDays} dnů`
        : 'není skladem';
    case 'preorder':
      return p.availableFrom
        ? `předobjednávka, k dispozici od ${p.availableFrom}`
        : 'předobjednávka';
    default:
      return 'dostupnost neověřena';
  }
}

/** Name without the variant part: the comma-separated segments all variants share. */
export function groupName(items: CanonicalProduct[]): string {
  const [first, ...rest] = items.map((p) => p.name.split(/,\s*/));
  if (!first) throw new Error('empty product group');
  let n = first.length;
  for (const segs of rest) {
    let i = 0;
    while (i < n && i < segs.length && segs[i] === first[i]) i++;
    n = i;
  }
  return n > 0 ? first.slice(0, n).join(', ') : (items[0]?.name ?? '');
}

/** The product page: the URL without the variant query when every variant shares it. */
function groupUrl(items: CanonicalProduct[]): string | undefined {
  const bases = new Set(items.map((p) => p.url.split(/[?#]/)[0]));
  if (items.length === 1) return items[0]?.url;
  return bases.size === 1 ? [...bases][0] : undefined;
}

/** Attribute names whose value differs between variants (usually Velikost, sometimes Barva). */
function varyingKeys(items: CanonicalProduct[]): string[] {
  const keys = new Set(items.flatMap((p) => Object.keys(p.attributes ?? {})));
  return [...keys].filter((k) => new Set(items.map((p) => p.attributes?.[k] ?? '')).size > 1);
}

function same<T>(values: T[]): T | undefined {
  const [first] = values;
  return values.every((v) => JSON.stringify(v) === JSON.stringify(first)) ? first : undefined;
}

export function productCard(group: ProductGroup): SyncDoc {
  const { key, items } = group;
  const [head] = items;
  if (!head) throw new Error(`product group ${key} is empty`);
  for (const p of items) assertShopUrl(p.url, `product ${p.externalId}`);

  const name = groupName(items);
  const url = groupUrl(items);
  const varying = items.length > 1 ? varyingKeys(items) : [];
  const shared = Object.entries(head.attributes ?? {}).filter(([k]) => !varying.includes(k));
  const price = same(items.map((p) => p.price));
  const originalPrice = same(items.map((p) => p.originalPrice));

  const lines = [`# ${name}`, '', `- Kód produktu: ${key}`];
  if (head.brand) lines.push(`- Značka: ${head.brand}`);
  if (head.categoryPath?.length) lines.push(`- Kategorie: ${head.categoryPath.join(' > ')}`);
  if (price) lines.push(`- Cena: ${formatMoney(price)}`);
  if (price && originalPrice) lines.push(`- Původní cena: ${formatMoney(originalPrice)}`);
  if (items.length === 1) lines.push(`- Dostupnost: ${availabilityText(head)}`);
  if (url) lines.push(`- Odkaz: ${url}`);
  if (shared.length) lines.push(`- Parametry: ${shared.map(([k, v]) => `${k}: ${v}`).join('; ')}`);

  if (items.length > 1) {
    const label = varying.length === 1 ? (varying[0] ?? 'varianta') : 'varianta';
    lines.push('', `Varianty (${label.toLowerCase()}: dostupnost):`);
    const inStock: string[] = [];
    for (const p of items) {
      const variant = varying.length
        ? varying
            .map((k) => (varying.length === 1 ? '' : `${k} `) + (p.attributes?.[k] ?? '?'))
            .join(', ')
        : p.name;
      const details = [availabilityText(p)];
      if (!price) details.push(formatMoney(p.price));
      if (!url) details.push(p.url);
      lines.push(`- ${variant}: ${details.join(', ')}`);
      if (p.availability === 'in_stock') inStock.push(variant);
    }
    lines.push('', inStock.length ? `Skladem: ${inStock.join(', ')}` : 'Skladem: žádná varianta');
  }

  if (head.description) lines.push('', `Popis: ${head.description}`);
  return { externalId: key, name, text: lines.join('\n'), docLanguage: docLanguage(head.language) };
}
