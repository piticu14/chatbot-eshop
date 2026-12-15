import type { CanonicalPage } from '@eshop-chat/contracts';

type Kind = CanonicalPage['kind'];

/**
 * Words in Czech, Slovak, English and German, without accents; matched at the start of a word. The
 * order decides for pages about two topics: "Doprava a platba" is shipping, "Reklamační řád" returns.
 */
const RULES: readonly (readonly [Kind, RegExp])[] = [
  // Before shipping and the rest: these pages mention delivery and payment too.
  ['terms', /\b(osobnich-udaj|osobnych-udaj|gdpr|cookie|privacy|datenschutz)/],
  [
    'returns',
    /\b(vracen|vratk|vrateni|vymen|reklamac|odstoupen|odstupen|zaruk|return|refund|exchange|warrant|rucksend|ruckgabe|widerruf)/,
  ],
  ['terms', /\b(obchodni-podmin|obchodne-podmien|vseobecne-(obchodni-)?podm|terms|conditions|agb)/],
  ['shipping', /\b(doprav|doruc|dodan|dodac|shipping|deliver|versand|lieferung)/],
  ['payment', /\b(platb|platebn|zaplat|payment|zahlung)/],
  ['faq', /\b(faq|dotaz|otazk|question|haufige-fragen)/],
  ['contact', /\b(kontakt|contact|prodejn|predajn|impressum)/],
];

const slug = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');

/** What a page is about, from its address and then its title. */
export function classifyPage(url: string, title: string): Kind {
  let path = new URL(url).pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Not valid UTF-8: the encoded path still works for plain words.
  }
  for (const text of [slug(path), slug(title)]) {
    const rule = RULES.find(([, words]) => words.test(text));
    if (rule) return rule[0];
  }
  return 'other';
}
