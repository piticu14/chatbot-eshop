import { CanonicalProductSchema } from '@eshop-chat/contracts';
import { describe, expect, it } from 'vitest';
import { sniffEncoding } from '../src/feed/text.ts';
import { htmlToText, parseHeurekaFeed, parsePrice, productContentHash } from '../src/index.ts';
import { collect, fixture, options } from './helpers.ts';

describe('htmlToText', () => {
  it('removes markup, scripts and comments and decodes entities', () => {
    expect(htmlToText('<p>A&nbsp;&amp;&nbsp;B</p><p>C</p><script>x()</script><!-- c -->')).toBe(
      'A & B C',
    );
    expect(htmlToText('  plain\n\n text\t ')).toBe('plain text');
    expect(htmlToText('<img src=x onerror=alert(1)>ok')).toBe('ok');
  });
});

describe('parsePrice', () => {
  it.each([
    ['1290', { amount: 1290 }],
    ['1290,50', { amount: 1290.5 }],
    ['1 290.50', { amount: 1290.5 }],
    ['15.00 CZK', { amount: 15, currency: 'CZK' }],
    ['16.5 eur', { amount: 16.5, currency: 'EUR' }],
  ])('%s', (raw, expected) => expect(parsePrice(raw)).toEqual(expected));

  it.each(['', 'zdarma', '-5', '1.2.3', '12 CZKK'])('rejects %j', (raw) => {
    expect(parsePrice(raw)).toBeUndefined();
  });
});

describe('contentHash', () => {
  it('ignores updatedAt and key order, changes with content', async () => {
    const a = await collect(parseHeurekaFeed(fixture('heureka-valid.xml'), options().opts));
    const b = await collect(
      parseHeurekaFeed(
        fixture('heureka-valid.xml'),
        options({ updatedAt: '2027-01-01T00:00:00Z' }).opts,
      ),
    );
    expect(b.map((p) => p.contentHash)).toEqual(a.map((p) => p.contentHash));
    expect(new Set(a.map((p) => p.contentHash)).size).toBe(a.length);
    expect(productContentHash({ x: 1, y: { b: 2, a: 1 } })).toBe(
      productContentHash({ y: { a: 1, b: 2 }, x: 1 }),
    );
    expect(productContentHash({ x: 1 })).not.toBe(productContentHash({ x: 2 }));
    for (const p of a) expect(p.contentHash).toMatch(/^sha256:[a-f0-9]{64}$/);
  });
});

describe('sniffEncoding', () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  it('reads BOMs and XML declarations', () => {
    expect(sniffEncoding(new Uint8Array([0xef, 0xbb, 0xbf, 0x3c]), true)).toBe('utf-8');
    expect(sniffEncoding(enc('<?xml version="1.0" encoding="Windows-1250"?>'), true)).toBe(
      'windows-1250',
    );
    expect(sniffEncoding(enc('<?xml version="1.0"?>'), true)).toBeUndefined();
    expect(sniffEncoding(enc('<?xml encoding="windows-1250"?>'), false)).toBeUndefined();
  });
});

describe('canonical schema', () => {
  it('rejects non-http URLs (javascript:, data:)', () => {
    const base = {
      externalId: 'x',
      name: 'x',
      price: { amount: 1, currency: 'CZK', vatIncluded: true },
      availability: 'in_stock',
      language: 'cs',
      updatedAt: '2026-12-14T08:00:00Z',
      contentHash: `sha256:${'a'.repeat(64)}`,
    };
    expect(
      CanonicalProductSchema.safeParse({ ...base, url: 'https://shop.example/x' }).success,
    ).toBe(true);
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'ftp://shop.example/x']) {
      expect(CanonicalProductSchema.safeParse({ ...base, url }).success).toBe(false);
    }
  });
});
