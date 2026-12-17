import type { ToolFindings } from './tools.ts';

/**
 * Model routing (guide B-07, owner decision 2026-12-17, from the Track A report): the fast model by
 * default; the strong model from the start for comparisons, product searches with two or more
 * conditions and long conversations; and for the final step when the search found nothing
 * convincing. Cheap text rules: a wrong guess costs a little money or a little quality, never safety.
 */
export const LONG_CONVERSATION_TURNS = 8;
/** Best rerank score below which the strong model writes the answer. */
export const LOW_CONFIDENCE = 0.6;

export type Tier = 'fast' | 'strong';

export interface RouteDecision {
  tier: Tier;
  reason: string;
}

const COMPARISON =
  /porovn|srovn|rozdíl|rozdil|lepší|lepsi|\bvs\.?\b|versus|compare|comparison|difference|better than|which is better/i;

const CONDITIONS: RegExp[] = [
  // price limit
  /\b(do|pod|max\.?|maximálně|maximalne|nejvýš|under|below|up to|less than)\s*\d|\d\s*(kč|czk|korun)|tisíc|tisic/i,
  // size
  /velikost|\bvel\.|\bsize\b|\b(xs|xl|xxl)\b|\b(3[5-9]|4[0-8])\b(?!\s*(l|kg|g|°|%|kč|czk|cm|mm)\b)/i,
  // stock
  /skladem|dostupn|in stock|available now|ihned/i,
  // gender or age
  /pánsk|pansk|dámsk|damsk|dětsk|detsk|\bmen'?s\b|\bwomen'?s\b|\bkids?\b|children/i,
  // colour
  /černá|černé|černou|cerna|modr|červen|cerven|zelen|bíl|bil[áé]|šed|sed[áé]|hněd|hned|\b(black|blue|red|green|white|grey|gray|brown)\b/i,
];

/**
 * A price, size or stock condition in the question: the search must go through search_products'
 * checks, so a plain search on the question is no use (B-08 prefetch).
 */
export function hasSearchCondition(question: string): boolean {
  return CONDITIONS.slice(0, 3).some((re) => re.test(question));
}

export function initialRoute(question: string, shopperTurns: number): RouteDecision {
  if (shopperTurns > LONG_CONVERSATION_TURNS) {
    return { tier: 'strong', reason: `conversation over ${LONG_CONVERSATION_TURNS} turns` };
  }
  if (COMPARISON.test(question)) return { tier: 'strong', reason: 'comparison' };
  const conditions = CONDITIONS.filter((re) => re.test(question)).length;
  if (conditions >= 2) return { tier: 'strong', reason: `${conditions} product conditions` };
  return { tier: 'fast', reason: 'default' };
}

/** After a tool round: should the strong model take over the next step? */
export function escalation(findings: ToolFindings[]): string | undefined {
  const conditions = Math.max(0, ...findings.map((f) => f.conditions ?? 0));
  if (conditions >= 2) return `${conditions} search conditions`;
  const scores = findings.flatMap((f) => (f.bestRelevance === undefined ? [] : [f.bestRelevance]));
  if (scores.length > 0 && Math.max(...scores) < LOW_CONFIDENCE) {
    return `best search relevance ${Math.max(...scores).toFixed(2)} < ${LOW_CONFIDENCE}`;
  }
  return undefined;
}
