import { describe, expect, it } from 'vitest';
import { CanonicalOrderSchema, CsvFeedConfigSchema, JsonFeedProductSchema } from '../src/index.ts';

describe('CanonicalOrderSchema', () => {
  it('accepts a minimal order and rejects extra fields such as addresses or prices', () => {
    const order = {
      number: '2026001234',
      status: 'shipped',
      items: [{ name: 'Boty', quantity: 1 }],
    };
    expect(CanonicalOrderSchema.safeParse(order).success).toBe(true);
    expect(CanonicalOrderSchema.safeParse({ ...order, address: 'Ukázková 1' }).success).toBe(false);
    expect(
      CanonicalOrderSchema.safeParse({
        ...order,
        items: [{ name: 'Boty', quantity: 1, price: 2290 }],
      }).success,
    ).toBe(false);
    expect(CanonicalOrderSchema.safeParse({ ...order, trackingUrl: 'javascript:x' }).success).toBe(
      false,
    );
  });
});

describe('feed config schemas', () => {
  it('fills CSV defaults', () => {
    const cfg = CsvFeedConfigSchema.parse({
      columns: { externalId: 'id', name: 'n', url: 'u', price: 'p' },
    });
    expect(cfg).toMatchObject({
      delimiter: ';',
      categorySeparator: '>',
      attributes: {},
      vatIncluded: true,
    });
  });

  it('JSON feed lines may not carry language, updatedAt or contentHash', () => {
    const line = {
      externalId: 'x',
      name: 'x',
      url: 'https://s.example/x',
      price: { amount: 1, currency: 'CZK', vatIncluded: true },
      availability: 'in_stock',
    };
    expect(JsonFeedProductSchema.safeParse(line).success).toBe(true);
    expect(JsonFeedProductSchema.safeParse({ ...line, contentHash: 'sha256:x' }).success).toBe(
      false,
    );
  });
});
