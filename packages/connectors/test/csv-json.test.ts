import { describe, expect, it } from 'vitest';
import { FeedParseError, parseCsvFeed, parseGoogleTsvFeed, parseJsonFeed } from '../src/index.ts';
import { byId, chunked, collect, fixture, options } from './helpers.ts';

const CSV_CONFIG = {
  columns: {
    externalId: 'kod',
    name: 'nazev',
    description: 'popis',
    url: 'odkaz',
    price: 'cena',
    originalPrice: 'puvodni_cena',
    availability: 'dostupnost',
    brand: 'znacka',
    category: 'kategorie',
  },
  attributes: { Velikost: 'velikost', Barva: 'barva' },
};

describe('parseCsvFeed', () => {
  it('maps a Czech Excel CSV (BOM, ";", decimal comma, quoted separators)', async () => {
    const { opts, issues } = options();
    const ps = await collect(parseCsvFeed(fixture('products.csv'), CSV_CONFIG, opts));
    expect(ps.map((p) => p.externalId)).toEqual(['CSV-1', 'CSV-2', 'CSV-3', 'CSV-6']);
    expect(byId(ps, 'CSV-1')).toMatchObject({
      name: 'Běžecké boty Trail X',
      description: 'Bota; nepromokavá & lehká',
      price: { amount: 1290.5, currency: 'CZK', vatIncluded: true },
      originalPrice: { amount: 1590 },
      availability: 'in_stock',
      brand: 'TrailCo',
      categoryPath: ['Sport', 'Běh'],
      attributes: { Velikost: '42', Barva: 'černá' },
    });
    expect(byId(ps, 'CSV-2')).toMatchObject({ availability: 'out_of_stock', deliveryDays: 3 });
    expect(byId(ps, 'CSV-3')).toMatchObject({ availability: 'out_of_stock' });
    expect(byId(ps, 'CSV-6')).toMatchObject({ availability: 'unknown' });
    expect(issues.map((i) => i.code)).toEqual(['invalid_record', 'missing_field']);
    expect(issues[1]?.itemId).toBe('CSV-5');
  });

  it('accepts extra availability values from the config', async () => {
    const config = {
      ...CSV_CONFIG,
      availabilityValues: { 'na objednávku': 'out_of_stock' as const },
    };
    const ps = await collect(parseCsvFeed(fixture('products.csv'), config, options().opts));
    expect(byId(ps, 'CSV-6').availability).toBe('out_of_stock');
  });

  it('rejects an invalid mapping up front', async () => {
    const bad = { columns: { externalId: 'kod' } } as unknown as typeof CSV_CONFIG;
    await expect(
      collect(parseCsvFeed(fixture('products.csv'), bad, options().opts)),
    ).rejects.toThrow();
  });
});

describe('parseJsonFeed (NDJSON)', () => {
  it('maps valid lines and reports invalid JSON, invalid products and unknown fields', async () => {
    const { opts, issues } = options();
    const ps = await collect(parseJsonFeed(fixture('products.ndjson'), opts));
    expect(ps.map((p) => p.externalId)).toEqual(['J-1', 'J-2']);
    expect(byId(ps, 'J-2')).toMatchObject({
      name: 'Lahev Steel',
      description: 'Nerezová lahev',
      availability: 'preorder',
      availableFrom: '2027-01-10',
      groupId: 'STEEL',
    });
    expect(issues.map((i) => [i.code, i.position])).toEqual([
      ['invalid_json', 3],
      ['invalid_item', 4],
      ['invalid_item', 6],
    ]);
    expect(issues[2]?.itemId).toBe('J-EXTRA');
  });
});

describe('not a feed at all (sync safety)', () => {
  const html = '<!DOCTYPE html>\n<html><body>Stránka nenalezena</body></html>\n';
  it('CSV without the mapped columns throws FeedParseError', async () => {
    await expect(
      collect(parseCsvFeed(chunked(html), CSV_CONFIG, options().opts)),
    ).rejects.toBeInstanceOf(FeedParseError);
  });
  it('Google TSV without required columns throws FeedParseError', async () => {
    await expect(collect(parseGoogleTsvFeed(chunked(html), options().opts))).rejects.toBeInstanceOf(
      FeedParseError,
    );
  });
  it('NDJSON whose first line is not JSON throws FeedParseError', async () => {
    await expect(collect(parseJsonFeed(chunked(html), options().opts))).rejects.toBeInstanceOf(
      FeedParseError,
    );
  });
});
