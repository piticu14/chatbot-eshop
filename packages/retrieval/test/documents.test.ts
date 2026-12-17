import { describe, expect, it } from 'vitest';
import {
  CHUNK_CHARS,
  chunkPage,
  type PageInput,
  type ProductInput,
  pageItem,
  productItem,
} from '../src/documents.ts';
import { foldText } from '../src/embedder.ts';

const product = (over: Partial<ProductInput> = {}): ProductInput => ({
  id: 'prod_1',
  externalId: 'RB-TRX-BLK-42',
  groupId: 'RB-TRX-BLK',
  sku: 'RB-TRX-BLK-42',
  ean: null,
  name: 'Trail X WP černé',
  description: 'Nepromokavé běžecké boty do terénu.',
  url: 'https://shop.example/p/trail-x',
  language: 'cs',
  priceAmount: 2290,
  priceCurrency: 'CZK',
  availability: 'in_stock',
  brand: 'RunLab',
  categoryPath: ['Sport', 'Běžecké boty'],
  attributes: { Velikost: '42', Nepromokavé: 'ano' },
  variants: null,
  ...over,
});

describe('productItem', () => {
  it('puts name, brand, category, attributes, SKU and description into one chunk', () => {
    const item = productItem(product());
    expect(item.chunks).toHaveLength(1);
    expect(item.chunks[0]).toBe(
      [
        'Trail X WP černé',
        'RunLab',
        'Sport > Běžecké boty',
        'Velikost: 42',
        'Nepromokavé: ano',
        'RB-TRX-BLK-42 RB-TRX-BLK',
        'Nepromokavé běžecké boty do terénu.',
      ].join('\n'),
    );
    expect(item.payload).toMatchObject({
      product_key: 'RB-TRX-BLK',
      availability: 'in_stock',
      price_amount: 2290,
      category_path: ['Sport', 'Běžecké boty'],
    });
  });

  it('uses the external ID as product key without a group', () => {
    expect(productItem(product({ groupId: null })).payload).toMatchObject({
      product_key: 'RB-TRX-BLK-42',
    });
  });

  it('leaves out empty optional fields', () => {
    const item = productItem(
      product({ brand: null, categoryPath: null, attributes: null, sku: null, description: null }),
    );
    expect(item.chunks[0]).toBe('Trail X WP černé\nRB-TRX-BLK-42 RB-TRX-BLK');
    expect(item.payload).not.toHaveProperty('brand');
    expect(item.payload).not.toHaveProperty('category_path');
  });
});

describe('chunkPage', () => {
  it('starts a chunk at each heading and prefixes title and heading path', () => {
    const text = [
      'Zboží posíláme do 2 dnů.',
      '## Zásilkovna',
      'Výdejní místa po celé ČR, 79 Kč.',
      '## Kurýr',
      'Doručení domů, 129 Kč.',
    ].join('\n\n');
    expect(chunkPage('Doprava', text, [])).toEqual([
      'Doprava\n\nZboží posíláme do 2 dnů.',
      'Doprava › Zásilkovna\n\nVýdejní místa po celé ČR, 79 Kč.',
      'Doprava › Kurýr\n\nDoručení domů, 129 Kč.',
    ]);
  });

  it('keeps nested headings and drops a heading that repeats the title', () => {
    const text = [
      '# Doprava',
      '## Česko',
      '### Zásilkovna',
      'Text A',
      '## Slovensko',
      'Text B',
    ].join('\n\n');
    expect(chunkPage('Doprava', text, [])).toEqual([
      'Doprava › Česko › Zásilkovna\n\nText A',
      'Doprava › Slovensko\n\nText B',
    ]);
  });

  it('packs short blocks together and splits long text near the limit with overlap', () => {
    const sentence = 'Vrácení zboží je možné do 30 dnů od převzetí bez udání důvodu. ';
    const long = sentence.repeat(40).trim();
    const chunks = chunkPage('Vrácení', `Krátký úvod.\n\nDruhý blok.\n\n${long}`, []);

    expect(chunks[0]).toMatch(/^Vrácení\n\nKrátký úvod\.\n\nDruhý blok\./);
    for (const c of chunks)
      expect(c.length).toBeLessThanOrEqual(CHUNK_CHARS + 'Vrácení\n\n'.length);
    const bodies = chunks.slice(1).map((c) => c.slice('Vrácení\n\n'.length));
    // Consecutive pieces of the long block overlap a little.
    for (let i = 1; i < bodies.length; i++) {
      const tail = (bodies[i - 1] ?? '').slice(-40);
      expect(bodies[i]).toContain(tail.slice(-20));
    }
    // Every sentence of the source is in some chunk.
    expect(chunks.join(' ')).toContain('bez udání důvodu');
  });

  it('gives a page without text its title as the only chunk', () => {
    const page: PageInput = {
      id: 'page_1',
      externalId: '/kontakt',
      url: 'https://shop.example/kontakt',
      title: 'Kontakt',
      kind: 'contact',
      text: '',
      headingPath: null,
      language: 'cs',
    };
    expect(pageItem(page).chunks).toEqual(['Kontakt']);
  });
});

describe('foldText', () => {
  it('lowercases and removes diacritics', () => {
    expect(foldText('Běžecké BOTY Žluťoučký')).toBe('bezecke boty zlutoucky');
  });
});
