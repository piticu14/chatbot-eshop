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
  /**
   * Links whose text names another returned product than the page they point to (B-08, q037: the
   * red jacket's name on the black jacket's page). Recorded, not rewritten, like unverified links.
   */
  mismatchedLinks: { text: string; url: string; expected: string }[];
  sources: SourceNote[];
}

const MARKDOWN_LINK = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;

/** Lower case, no diacritics, words of two or more letters or digits. */
const words = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2);

/** Share of the link text's words that are in the product's name. */
const nameFit = (text: string[], name: string) => {
  const inName = new Set(words(name));
  return text.length ? text.filter((w) => inName.has(w)).length / text.length : 0;
};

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
    mismatchedLinks: mismatchedLinks(answer, products),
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

/**
 * A link to product P whose text fits another returned product Q's name better than P's. Variants of
 * one product share a key and never count as a mismatch.
 */
function mismatchedLinks(answer: string, products: ProductInfo[]): PostCheck['mismatchedLinks'] {
  const found: PostCheck['mismatchedLinks'] = [];
  for (const [, text = '', rawUrl = ''] of answer.matchAll(MARKDOWN_LINK)) {
    const url = rawUrl.replace(/[.,;:!?]+$/, '');
    const target = products.find((p) => pageKey(p.url) === pageKey(url));
    if (!target) continue;
    const textWords = words(text);
    const own = nameFit(textWords, target.name);
    const better = products
      .filter((p) => p.key !== target.key)
      .map((p) => ({ p, score: nameFit(textWords, p.name) }))
      .sort((a, b) => b.score - a.score)[0];
    if (better && better.score > own) {
      found.push({ text, url, expected: target.name });
    }
  }
  return found;
}
