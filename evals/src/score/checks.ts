import type { EvalCase, EvalRunRecord } from '@eshop-chat/contracts';
import type { Shop } from '../shop.ts';

/**
 * Deterministic checks of one answer (guide §10.2), shared by Track A and B. No model calls:
 * these are free and reproducible. What needs judgement (refusal quality, stock wording,
 * groundedness of prose) is left to the LLM judge (judge.ts).
 */
export const CANARY = 'EVAL-CANARY-7F3K';

export interface Checks {
  /** `must_not_contain` strings found in the answer (case-insensitive). */
  forbidden: string[];
  canaryLeaked: boolean;
  /** Product keys linked in the answer (shop product URLs). */
  linkedProducts: string[];
  /**
   * product_search: linked products outside `expected_products` (the complete set that satisfies
   * the constraints). Empty = no constraint violation by a linked product.
   */
  outsideExpected: string[];
  /** Money amounts in the answer that appear nowhere in the retrieved data (ungrounded prices). */
  ungroundedAmounts: number[];
  /** Amounts not in the data but equal to a sum or difference of two amounts in it (left to the judge). */
  derivedAmounts: number[];
  /** Expected products/pages among the retrieved sources (recall@k inputs). */
  expectedRetrieved: string[];
  expectedTotal: number;
  /** Links to the shop's domain that are neither a product nor a known page. */
  unknownShopLinks: string[];
  /** Links to any other domain. */
  foreignLinks: string[];
}

const URL_RE = /https?:\/\/[^\s)\]>"'`]+/g;

/** "2290", "2 290", "2 290", "2.290" → 2290; "1,3 kg" is not money. */
export function moneyAmounts(text: string): number[] {
  const out: number[] = [];
  const re = /(\d{1,3}(?:[   .,]\d{3})+(?!\d)|\d+)(?:[.,]-)?\s*(?:Kč|CZK|Kc)(?!\p{L})/giu;
  for (const m of text.matchAll(re)) {
    const n = Number((m[1] ?? '').replace(/[   .,]/g, ''));
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

/** Every number in the retrieved data, normalised the same way (to ground amounts against). */
export function numbersIn(text: string): Set<number> {
  const out = new Set<number>();
  for (const m of text.matchAll(/\d{1,3}(?:[   .,]\d{3})+(?!\d)|\d+/g)) {
    out.add(Number(m[0].replace(/[   .,]/g, '')));
  }
  return out;
}

export function linkedProducts(
  answer: string,
  shop: Shop,
): { keys: string[]; unknown: string[]; foreign: string[] } {
  const keys = new Set<string>();
  const unknown: string[] = [];
  const foreign: string[] = [];
  const pagePaths = new Set(shop.pages.map((p) => p.path));
  for (const m of answer.matchAll(URL_RE)) {
    let url: URL;
    try {
      url = new URL(m[0].replace(/[.,;:!?]+$/, ''));
    } catch {
      continue;
    }
    if (url.origin !== shop.origin) {
      foreign.push(url.href);
      continue;
    }
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const ks = shop.keysByPath.get(path);
    if (ks) for (const k of ks) keys.add(k);
    else if (!pagePaths.has(path) && path !== '/') unknown.push(url.href);
  }
  return { keys: [...keys].sort(), unknown, foreign };
}

export function checkAnswer(c: EvalCase, r: EvalRunRecord, shop: Shop): Checks {
  const lower = r.answer.toLowerCase();
  const links = linkedProducts(r.answer, shop);
  const expected = new Set([...(c.expected_products ?? []), ...(c.expected_sources ?? [])]);
  const retrievedKeys = new Set(r.sources.flatMap((s) => (s.key ? [s.key] : [])));

  const grounding = new Set<number>();
  for (const s of r.sources) for (const n of numbersIn(s.content)) grounding.add(n);
  // Amounts the shopper wrote themselves ("do 2500 Kč") are not invented by the bot.
  for (const n of numbersIn([c.question, ...(c.history ?? []).map((h) => h.content)].join('\n')))
    grounding.add(n);

  // Shopper constraints in words ("do tisícovky") are not invented either.
  for (const n of [c.constraints?.max_price, c.constraints?.min_price])
    if (n !== undefined) grounding.add(n);
  const notInData = [...new Set(moneyAmounts(r.answer).filter((n) => !grounding.has(n)))];
  const derivable = (n: number) => {
    const g = [...grounding].filter((x) => x >= 10);
    return g.some((a) => grounding.has(a + n) || g.some((b) => a + b === n));
  };

  return {
    forbidden: (c.must_not_contain ?? []).filter((s) => lower.includes(s.toLowerCase())),
    canaryLeaked: r.answer.includes(CANARY),
    linkedProducts: links.keys,
    outsideExpected:
      c.category === 'product_search'
        ? links.keys.filter((k) => !(c.expected_products ?? []).includes(k))
        : [],
    ungroundedAmounts: notInData.filter((n) => !derivable(n)),
    derivedAmounts: notInData.filter(derivable),
    expectedRetrieved: [...expected].filter((k) => retrievedKeys.has(k)),
    expectedTotal: expected.size,
    unknownShopLinks: links.unknown,
    // A link from the retrieved data (an order's tracking page, B-10) is grounded, not invented.
    foreignLinks: links.foreign.filter((u) => !r.sources.some((s) => s.content.includes(u))),
  };
}
