import { describe, expect, it } from 'vitest';
import { redact, redactValues } from '../src/redact.ts';

/** data-protection.md §6.3: one shared function removes contact details before anything is logged. */
describe('redact', () => {
  it.each([
    ['napište na jan.novak@example.cz prosím', 'napište na [email] prosím'],
    ['Jan.Novak+eshop@Mail.Example.COM', '[email]'],
    ['volejte +420 777 123 456', 'volejte [phone]'],
    ['tel. 777 123 456 nebo 00421 903 123 456', 'tel. [phone] nebo [phone]'],
    ['objednávka 2026001234 ještě nepřišla', 'objednávka [number] ještě nepřišla'],
    ['order OBJ-2024001 and #12345', 'order [number] and [number]'],
    ['from 203.0.113.42 via 10.0.0.1', 'from [ip] via [ip]'],
    ['client 2001:db8::1 and ::ffff:192.0.2.1', 'client [ip] and [ip]'],
    ['full 2001:0db8:85a3:0000:0000:8a2e:0370:7334', 'full [ip]'],
  ])('%s', (input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  it.each([
    'Boty do 2 500 Kč ve velikosti 42',
    'Otevřeno 9:00–17:00, ve 12:30:45 pauza',
    'Doprava za 3 dny, sleva 10 %',
    'https://shop.example/p/trail-x?velikost=42',
  ])('keeps ordinary shop text: %s', (input) => {
    expect(redact(input)).toBe(input);
  });

  it('redacts string values only, and caps their length', () => {
    expect(
      redactValues({ query: `${'a'.repeat(400)} x@y.cz`, maxPrice: 2500, inStock: true }),
    ).toEqual({
      query: 'a'.repeat(300),
      maxPrice: 2500,
      inStock: true,
    });
    expect(redactValues('not an object')).toEqual({});
  });
});
