import { describe, expect, it } from 'vitest';
import { parseGoogleTsvFeed, parseGoogleXmlFeed } from '../src/index.ts';
import { byId, collect, fixture, options } from './helpers.ts';

describe('parseGoogleXmlFeed', () => {
  it('maps RSS items with the g: namespace', async () => {
    const { opts, issues } = options({ language: 'en' });
    const ps = await collect(parseGoogleXmlFeed(fixture('google.xml'), opts));
    expect(ps.map((p) => p.externalId)).toEqual(['G1-42', 'G2', 'G3']);
    expect(byId(ps, 'G1-42')).toMatchObject({
      groupId: 'G1',
      sku: 'TRX-42',
      ean: '2000000010014',
      name: 'Trail X running shoes, size 42',
      description: 'Waterproof trail shoe.',
      price: { amount: 1990, currency: 'CZK', vatIncluded: true },
      originalPrice: { amount: 2290, currency: 'CZK', vatIncluded: true },
      availability: 'in_stock',
      brand: 'TrailCo',
      categoryPath: ['Sport', 'Running', 'Shoes'],
      attributes: { color: 'Black', size: '42', gender: 'male', Drop: '8 mm', Weight: '310 g' },
      language: 'en',
    });
    expect(issues).toMatchObject([{ itemId: 'G4-NO-LINK', code: 'missing_field' }]);
  });

  it('handles pre-orders, backorders, plain title/link and category fallbacks', async () => {
    const ps = await collect(parseGoogleXmlFeed(fixture('google.xml'), options().opts));
    expect(byId(ps, 'G2')).toMatchObject({
      name: 'Expedition 2 tent',
      url: 'https://shop.example/p/expedition-2',
      availability: 'preorder',
      availableFrom: '2027-01-15',
      categoryPath: ['Sporting Goods', 'Outdoor Recreation', 'Camping & Hiking', 'Tents'],
    });
    const g3 = byId(ps, 'G3');
    expect(g3).toMatchObject({
      availability: 'out_of_stock',
      price: { amount: 16.5, currency: 'EUR' },
    });
    expect(g3).not.toHaveProperty('categoryPath'); // numeric google_product_category is not a path
  });
});

describe('parseGoogleTsvFeed', () => {
  it('maps TSV rows (header names with or without g:) and reports short rows', async () => {
    const { opts, issues } = options();
    const ps = await collect(parseGoogleTsvFeed(fixture('google.tsv'), opts));
    expect(ps.map((p) => p.externalId)).toEqual(['G1-42', 'G2']);
    expect(byId(ps, 'G1-42')).toMatchObject({
      price: { amount: 1990 },
      originalPrice: { amount: 2290 },
      availability: 'in_stock',
      groupId: 'G1',
      attributes: { color: 'Black', size: '42' },
      categoryPath: ['Sport', 'Running', 'Shoes'],
    });
    expect(byId(ps, 'G2')).toMatchObject({ availability: 'out_of_stock' });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('invalid_record');
  });

  it('gives the same products as the XML feed for the same data', async () => {
    const xml = await collect(parseGoogleXmlFeed(fixture('google.xml'), options().opts));
    const tsv = await collect(parseGoogleTsvFeed(fixture('google.tsv'), options().opts));
    const pick = (ps: typeof xml) =>
      ps
        .filter((p) => p.externalId === 'G1-42')
        .map(({ externalId, price, originalPrice, groupId }) => ({
          externalId,
          price,
          originalPrice,
          groupId,
        }));
    expect(pick(tsv)).toEqual(pick(xml));
  });
});
