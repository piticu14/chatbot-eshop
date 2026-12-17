import type { ProductCard } from '@eshop-chat/contracts';
import type { AnswerSource, SourceNote } from './answer.ts';
import type { PageInfo, ProductInfo } from './shop-tools.ts';

/**
 * After the answer (guide B-07): product cards only for products the answer mentions AND a tool
 * returned; pages only when the answer links them. Links to anything else are reported, not removed:
 * the text has already been streamed (owner decision 2026-12-17).
 */
export const MAX_CARDS = 5;

export interface PostCheck {
  cards: ProductCard[];
  pages: AnswerSource[];
  unverifiedLinks: string[];
  sources: SourceNote[];
}

const URL_RE = /https?:\/\/[^\s)\]>"'`]+/g;

/** Same page, ignoring query and trailing slash: variant links differ only in `?velikost=…`. */
const pageKey = (url: string) => {
  try {
    const u = new URL(url.replace(/[.,;:!?]+$/, ''));
    return `${u.origin}${u.pathname.replace(/\/+$/, '') || '/'}`;
  } catch {
    return url;
  }
};

export function postCheck(
  answer: string,
  products: ProductInfo[],
  pages: PageInfo[],
  allowed: { shopUrl?: string | undefined } = {},
): PostCheck {
  const links = [...answer.matchAll(URL_RE)].map((m) => m[0].replace(/[.,;:!?]+$/, ''));
  const linked = new Set(links.map(pageKey));
  const lower = answer.toLowerCase();

  // In order of first mention, one card per product key.
  const mentioned = new Map<string, { at: number; product: ProductInfo }>();
  for (const p of products) {
    const atLink = linked.has(pageKey(p.url)) ? answer.indexOf(p.url.split('?')[0] ?? p.url) : -1;
    const atName = lower.indexOf(p.name.toLowerCase());
    const at = [atLink, atName].filter((i) => i >= 0).sort((a, b) => a - b)[0];
    if (at === undefined) continue;
    const seen = mentioned.get(p.key);
    if (!seen || at < seen.at) mentioned.set(p.key, { at, product: p });
  }
  const shown = [...mentioned.values()]
    .sort((a, b) => a.at - b.at)
    .slice(0, MAX_CARDS)
    .map((m) => m.product);

  const known = new Set([
    ...products.map((p) => pageKey(p.url)),
    ...pages.map((p) => pageKey(p.url)),
    ...(allowed.shopUrl ? [pageKey(allowed.shopUrl)] : []),
  ]);
  const usedPages = uniqueBy(
    pages.filter((p) => linked.has(pageKey(p.url))),
    (p) => pageKey(p.url),
  );

  return {
    cards: shown.map(toCard),
    pages: usedPages.map((p) => ({ id: p.id, url: p.url, title: p.title })),
    unverifiedLinks: [...new Set(links.filter((l) => !known.has(pageKey(l))))],
    sources: [
      ...shown.map(
        (p): SourceNote => ({
          kind: 'product',
          id: p.key,
          url: p.url,
          name: p.name,
          price: `${p.price.amount} ${p.price.currency}`,
          availability: p.availability,
        }),
      ),
      ...usedPages.map((p): SourceNote => ({ kind: 'page', id: p.id, url: p.url, title: p.title })),
    ],
  };
}

function toCard(p: ProductInfo): ProductCard {
  return {
    externalId: p.externalId,
    name: p.name,
    url: p.url,
    ...(p.imageUrl ? { imageUrl: p.imageUrl } : {}),
    price: p.price,
    ...(p.originalPrice ? { originalPrice: p.originalPrice } : {}),
    availability: p.availability,
  };
}

function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const k = key(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
