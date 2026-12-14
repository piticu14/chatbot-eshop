import type { ProductConstraints } from '@eshop-chat/contracts';
import type { SnapshotItem } from '../fixtures/generate.ts';

const norm = (s: string) => s.trim().toLocaleLowerCase('cs');

/** Leading number of a parameter value: "30 l" → 30, "-5 °C" → -5, "1,1 kg" → 1.1. */
export function leadingNumber(value: string): number | undefined {
  const m = /^\s*(-?\d+(?:[.,]\d+)?)/.exec(value);
  return m?.[1] === undefined ? undefined : Number(m[1].replace(',', '.'));
}

/** True when one feed item (variant) satisfies every given constraint. */
export function itemMatches(item: SnapshotItem, c: ProductConstraints): boolean {
  if (c.max_price !== undefined && item.priceVat > c.max_price) return false;
  if (c.min_price !== undefined && item.priceVat < c.min_price) return false;
  if (c.in_stock === true && item.deliveryDate !== 0) return false;
  if (c.size !== undefined && norm(item.params.Velikost ?? '') !== norm(c.size)) return false;
  if (
    c.category !== undefined &&
    !item.categoryPath.some((p) => norm(p) === norm(c.category ?? ''))
  ) {
    return false;
  }
  if (c.brand !== undefined && norm(item.manufacturer) !== norm(c.brand)) return false;
  if (c.color !== undefined && norm(item.params.Barva ?? '') !== norm(c.color)) return false;
  if (c.gender !== undefined) {
    const g = item.params['Pohlaví'];
    const ok = g === c.gender || (g === 'unisex' && c.gender !== 'dětské');
    if (!ok) return false;
  }
  for (const [name, value] of Object.entries(c.attributes ?? {})) {
    if (norm(item.params[name] ?? '') !== norm(value)) return false;
  }
  for (const [name, range] of Object.entries(c.attribute_ranges ?? {})) {
    const raw = item.params[name];
    const n = raw === undefined ? undefined : leadingNumber(raw);
    if (n === undefined) return false;
    if (range.min !== undefined && n < range.min) return false;
    if (range.max !== undefined && n > range.max) return false;
  }
  return true;
}

/** Product keys (sorted, unique) that have at least one variant matching the constraints. */
export function matchProducts(items: SnapshotItem[], c: ProductConstraints): string[] {
  return [...new Set(items.filter((i) => itemMatches(i, c)).map((i) => i.productKey))].sort();
}
