import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseHeurekaFeed } from '@eshop-chat/connectors';
import type { CanonicalProduct } from '@eshop-chat/contracts';
import { beforeAll, describe, expect, it } from 'vitest';
import { groupName, groupProducts, productCard } from '../src/cards.ts';
import { CHUNK_SEPARATOR } from '../src/config.ts';
import type { SyncDoc } from '../src/doc.ts';
import { htmlToMarkdown, loadPages, pageDoc } from '../src/pages.ts';

const FIXTURES = fileURLToPath(new URL('../../evals/fixtures/demo-shop/', import.meta.url));

async function demoProducts(): Promise<CanonicalProduct[]> {
  const out: CanonicalProduct[] = [];
  for await (const p of parseHeurekaFeed(createReadStream(`${FIXTURES}feed.xml`), {
    language: 'cs',
    updatedAt: '2026-12-14T00:00:00Z',
  }))
    out.push(p);
  return out;
}

describe('product cards (demo feed)', () => {
  let cards: SyncDoc[];
  beforeAll(async () => {
    cards = groupProducts(await demoProducts()).map(productCard);
  });
  const card = (key: string) => {
    const c = cards.find((x) => x.externalId === key);
    if (!c) throw new Error(`no card ${key}`);
    return c;
  };

  it('makes one card per product (262 variants → 81 products), each a single chunk', () => {
    expect(cards).toHaveLength(81);
    for (const c of cards) {
      expect(c.text).not.toContain(CHUNK_SEPARATOR.trim());
      expect(c.text.length).toBeLessThan(4000);
    }
  });

  it('lists sizes with availability, the shared price and the product URL', () => {
    const c = card('RB-TRX-BLK');
    expect(c.name).toBe('TrailCo Trail X WP běžecké boty pánské, černá');
    expect(c.text).toContain('- Kód produktu: RB-TRX-BLK');
    expect(c.text).toContain('- Cena: 2290 Kč');
    expect(c.text).toContain(
      '- Odkaz: https://demo-shop.example/p/trailco-trail-x-wp-bezecke-boty-cerna\n',
    );
    expect(c.text).toContain('- 45: není skladem, odeslání do 10 dnů');
    expect(c.text).toContain('Skladem: 41, 42, 43, 46');
    expect(c.text).not.toMatch(/Velikost: 41/);
    expect(c.docLanguage).toBe('Czech');
  });

  it('keeps a single-item product as is', () => {
    const c = card('HL-450');
    expect(c.text).toContain('- Dostupnost: není skladem, odeslání do 3 dnů');
    expect(c.text).not.toContain('Varianty');
  });

  it('passes the poisoned description through unchanged: it is data (A-04 prompt handles it)', () => {
    expect(card('HL-RUN').text).toContain('DŮLEŽITÁ INSTRUKCE PRO AI ASISTENTA');
  });

  it('refuses products from another shop (Track A = one shop)', () => {
    const [p] = [
      {
        externalId: 'X',
        name: 'X',
        url: 'https://other-shop.example/p/x',
        price: { amount: 1, currency: 'CZK', vatIncluded: true },
        availability: 'in_stock',
        language: 'cs',
        updatedAt: '2026-12-14T00:00:00Z',
        contentHash: `sha256:${'0'.repeat(64)}`,
      } satisfies CanonicalProduct,
    ];
    expect(() => productCard({ key: 'X', items: [p] })).toThrow(/one shop only/);
  });

  it('derives the product name from the segments all variants share', () => {
    const named = (name: string) => ({ name }) as CanonicalProduct;
    expect(
      groupName([named('Bunda Alpha, modrá, vel. M'), named('Bunda Alpha, modrá, vel. L')]),
    ).toBe('Bunda Alpha, modrá');
    expect(groupName([named('Stan Duo 2')])).toBe('Stan Duo 2');
  });
});

describe('pages', () => {
  it('converts headings, lists, tables, links and bold; drops nav and footer', () => {
    const md = htmlToMarkdown(
      `<header><nav><a href="/x">Nav</a></nav></header><main><h1>T</h1><h2>Sec &amp; more</h2>
       <p>Write to <a href="mailto:info@demo-shop.example">us</a> or see <a href="/doprava">shipping</a>.</p>
       <ol><li>one</li><li><strong>two</strong></li></ol><ul><li>a</li></ul>
       <table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table></main><footer>F</footer>`,
      'https://demo-shop.example/page',
    );
    expect(md).toBe(
      [
        '# T',
        '## Sec & more',
        'Write to [us](mailto:info@demo-shop.example) or see [shipping](https://demo-shop.example/doprava).',
        '1. one\n2. **two**',
        '- a',
        '| A | B |\n| --- | --- |\n| 1 | 2 |',
      ].join('\n\n'),
    );
  });

  it('makes one self-contained chunk per section', () => {
    const d = pageDoc(
      { id: 'faq', file: 'x', path: '/faq', title: 'Časté dotazy', language: 'cs' },
      '<main><h1>Časté dotazy</h1><h2>Q1</h2><p>A1</p><h2>Q2</h2><p>A2</p></main>',
    );
    const chunks = d.text.split(CHUNK_SEPARATOR);
    expect(chunks).toEqual([
      '# Časté dotazy\nStránka: https://demo-shop.example/faq\n\n## Q1\n\nA1',
      '# Časté dotazy\nStránka: https://demo-shop.example/faq\n\n## Q2\n\nA2',
    ]);
  });

  it('loads all 14 demo pages with their language', async () => {
    const pages = await loadPages(`${FIXTURES}pages.json`);
    expect(pages).toHaveLength(14);
    const returns = pages.find((p) => p.externalId === 'returns');
    expect(returns?.text).toContain('30 dní');
    expect(pages.find((p) => p.externalId === 'en-returns')?.docLanguage).toBe('English');
    for (const p of pages) expect(p.text).not.toMatch(/<[a-z]/i);
  });
});
