import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CanonicalProductSchema } from '@eshop-chat/contracts';
import { describe, expect, it } from 'vitest';
import { FeedParseError, mapDeliveryDate, parseHeurekaFeed, parseZboziFeed } from '../src/index.ts';
import {
  byId,
  chunked,
  collect,
  collectUntilError,
  FIXTURES,
  fixture,
  options,
} from './helpers.ts';

describe('parseHeurekaFeed – valid feed', () => {
  it('maps every SHOPITEM to a valid CanonicalProduct', async () => {
    const { opts, issues } = options();
    const ps = await collect(parseHeurekaFeed(fixture('heureka-valid.xml'), opts));
    expect(ps.map((p) => p.externalId)).toEqual(['A-1', 'A-2', 'B-1', 'C-1']);
    expect(issues).toEqual([]);
    for (const p of ps) expect(CanonicalProductSchema.safeParse(p).success).toBe(true);
  });

  it('maps fields, variants, categories and parameters', async () => {
    const ps = await collect(parseHeurekaFeed(fixture('heureka-valid.xml'), options().opts));
    const a1 = byId(ps, 'A-1');
    expect(a1).toMatchObject({
      groupId: 'G-1',
      ean: '2000000010014',
      name: 'TrailCo Trail X běžecké boty, vel. 42',
      url: 'https://shop.example/p/trail-x?velikost=42',
      imageUrl: 'https://shop.example/img/trail-x.jpg',
      price: { amount: 1290.5, currency: 'CZK', vatIncluded: true },
      availability: 'in_stock',
      brand: 'TrailCo',
      categoryPath: ['Sport', 'Běh', 'Běžecké boty'],
      attributes: { Velikost: '42', Barva: 'černá, oranžová' },
      language: 'cs',
      updatedAt: '2026-12-14T08:00:00Z',
    });
    expect(byId(ps, 'A-2')).toMatchObject({
      groupId: 'G-1',
      price: { amount: 1290.5 },
      availability: 'out_of_stock',
      deliveryDays: 5,
      categoryPath: ['Sport', 'Běh', 'Běžecké boty'],
    });
    expect(byId(ps, 'B-1')).toMatchObject({
      availability: 'preorder',
      availableFrom: '2027-03-01',
    });
    const c1 = byId(ps, 'C-1');
    expect(c1).toMatchObject({ name: 'Čelovka Spark 200', availability: 'unknown' });
    expect(c1).not.toHaveProperty('categoryPath');
    expect(c1).not.toHaveProperty('imageUrl');
  });

  it('turns HTML descriptions into plain text', async () => {
    const ps = await collect(parseHeurekaFeed(fixture('heureka-valid.xml'), options().opts));
    expect(byId(ps, 'A-1').description).toBe(
      'Nepromokavá bota pro trail. Drop 8 mm Hmotnost 310 g Cena & kvalita é',
    );
    expect(byId(ps, 'B-1').description).toBe('Stan do sněhu & větru');
  });

  it('gives the same result for any chunking (multi-byte characters split across chunks)', async () => {
    const xml = readFileSync(join(FIXTURES, 'heureka-valid.xml'));
    const whole = await collect(parseHeurekaFeed([xml], options().opts));
    for (const size of [1, 3, 7, 64]) {
      expect(await collect(parseHeurekaFeed(chunked(xml, size), options().opts))).toEqual(whole);
    }
  });
});

describe('parseHeurekaFeed – bad items', () => {
  it('skips invalid items, reports each one and keeps going', async () => {
    const { opts, issues } = options();
    const ps = await collect(parseHeurekaFeed(fixture('heureka-missing-fields.xml'), opts));
    expect(ps.map((p) => p.externalId)).toEqual(['OK-1']);
    expect(issues.map((i) => [i.itemId, i.code])).toEqual([
      ['NO-URL', 'missing_field'],
      [undefined, 'missing_field'],
      ['BAD-PRICE', 'invalid_value'],
      ['JS-URL', 'invalid_item'],
      ['NO-PRICE', 'missing_field'],
    ]);
    expect(issues.map((i) => i.position)).toEqual([2, 3, 4, 5, 6]);
  });
});

describe('parseHeurekaFeed – broken feed', () => {
  it('yields the items before malformed XML, then throws FeedParseError', async () => {
    const { products, error } = await collectUntilError(
      parseHeurekaFeed(fixture('heureka-broken.xml'), options().opts),
    );
    expect(products.map((p) => p.externalId)).toEqual(['OK-1', 'OK-2']);
    expect(error).toBeInstanceOf(FeedParseError);
    expect((error as FeedParseError).itemsBeforeError).toBe(2);
    expect((error as Error).message).toMatch(/line 5/);
  });

  it('throws on a truncated feed (e.g. an interrupted download)', async () => {
    const xml = readFileSync(join(FIXTURES, 'heureka-valid.xml'), 'utf8');
    const cut = xml.slice(0, xml.indexOf('<ITEM_ID>B-1'));
    const { products, error } = await collectUntilError(
      parseHeurekaFeed(chunked(cut), options().opts),
    );
    expect(products.map((p) => p.externalId)).toEqual(['A-1', 'A-2']);
    expect(error).toBeInstanceOf(FeedParseError);
  });

  it.each([
    ['empty body', ''],
    ['HTML error page', '<html><body><p>502 Bad Gateway</p></body></html>'],
    ['wrong XML document', '<?xml version="1.0"?><rss><channel></channel></rss>'],
  ])('throws on %s instead of returning 0 products', async (_label, body) => {
    const { products, error } = await collectUntilError(
      parseHeurekaFeed(chunked(body), options().opts),
    );
    expect(products).toEqual([]);
    expect(error).toBeInstanceOf(FeedParseError);
  });

  it('accepts a valid feed with no items (0 products, no error)', async () => {
    const ps = await collect(parseHeurekaFeed(chunked('<SHOP></SHOP>'), options().opts));
    expect(ps).toEqual([]);
  });

  it('throws on an unsupported encoding', async () => {
    const xml = '<?xml version="1.0" encoding="x-unknown-enc"?><SHOP></SHOP>';
    const { error } = await collectUntilError(parseHeurekaFeed(chunked(xml), options().opts));
    expect(error).toBeInstanceOf(FeedParseError);
    expect((error as Error).message).toMatch(/encoding/i);
  });
});

describe('encodings and Zboží', () => {
  it('decodes a windows-1250 feed from its XML declaration', async () => {
    const ps = await collect(parseHeurekaFeed(fixture('heureka-cp1250.xml'), options().opts));
    expect(ps[0]?.name).toBe('Žluťoučký kůň úpěl ďábelské ódy');
  });

  it('reads Zboží.cz feeds in their namespace; DELIVERY_DATE -1 is unknown', async () => {
    const ps = await collect(parseZboziFeed(fixture('zbozi.xml'), options().opts));
    expect(ps).toHaveLength(1);
    expect(ps[0]).toMatchObject({
      externalId: 'Z-1',
      availability: 'unknown',
      categoryPath: ['Sport', 'Kempování'],
      attributes: { Objem: '1 l' },
    });
  });

  it('maps DELIVERY_DATE values', () => {
    expect(mapDeliveryDate('0')).toEqual({ availability: 'in_stock' });
    expect(mapDeliveryDate('14')).toEqual({ availability: 'out_of_stock', deliveryDays: 14 });
    expect(mapDeliveryDate('2027-02-15')).toEqual({
      availability: 'preorder',
      availableFrom: '2027-02-15',
    });
    expect(mapDeliveryDate('')).toEqual({ availability: 'unknown' });
    expect(mapDeliveryDate('-1')).toEqual({ availability: 'unknown' });
    expect(mapDeliveryDate(undefined)).toEqual({ availability: 'unknown' });
  });
});

describe('cancellation', () => {
  it('stops when the signal is aborted', async () => {
    const ctrl = new AbortController();
    ctrl.abort(new Error('stop'));
    const { error } = await collectUntilError(
      parseHeurekaFeed(fixture('heureka-valid.xml'), options({ signal: ctrl.signal }).opts),
    );
    expect((error as Error).message).toBe('stop');
  });
});
