/**
 * Child process for memory.test.ts: streams a generated 50,000-item Heureka feed through the parser
 * and prints {count, maxRssMb, feedMb}. Run directly: node test/memory/heureka-50k.ts
 */
import { resourceUsage } from 'node:process';
import { parseHeurekaFeed } from '../../src/index.ts';

const ITEMS = Number(process.argv[2] ?? 50_000);
const encoder = new TextEncoder();
let bytes = 0;

async function* feed(): AsyncGenerator<Uint8Array> {
  const out = (s: string) => {
    const b = encoder.encode(s);
    bytes += b.length;
    return b;
  };
  yield out('<?xml version="1.0" encoding="utf-8"?>\n<SHOP>\n');
  const description = 'Lehká nepromokavá bota na běh v terénu s agresivní podrážkou. '.repeat(12);
  for (let i = 0; i < ITEMS; i++) {
    yield out(`<SHOPITEM><ITEM_ID>ITEM-${i}</ITEM_ID><ITEMGROUP_ID>GROUP-${i >> 3}</ITEMGROUP_ID>
<PRODUCTNAME>Testovací produkt číslo ${i}, velikost ${36 + (i % 10)}</PRODUCTNAME>
<DESCRIPTION><![CDATA[<p>${description}</p><ul><li>Položka ${i}</li></ul>]]></DESCRIPTION>
<URL>https://shop.example/p/${i}</URL><IMGURL>https://shop.example/img/${i}.jpg</IMGURL>
<PRICE_VAT>${(i % 5000) + 99},90</PRICE_VAT><MANUFACTURER>Značka ${i % 40}</MANUFACTURER>
<CATEGORYTEXT>Heureka.cz | Sport | Kategorie ${i % 30} | Podkategorie ${i % 7}</CATEGORYTEXT>
<EAN>${String(2000000000000 + i)}</EAN><DELIVERY_DATE>${i % 4}</DELIVERY_DATE>
<PARAM><PARAM_NAME>Velikost</PARAM_NAME><VAL>${36 + (i % 10)}</VAL></PARAM>
<PARAM><PARAM_NAME>Barva</PARAM_NAME><VAL>barva ${i % 12}</VAL></PARAM>
</SHOPITEM>\n`);
  }
  yield out('</SHOP>\n');
}

let count = 0;
for await (const _p of parseHeurekaFeed(feed(), {
  language: 'cs',
  updatedAt: '2026-12-14T08:00:00Z',
})) {
  count++;
}
console.log(
  JSON.stringify({
    count,
    maxRssMb: Math.round(resourceUsage().maxRSS / 1024),
    feedMb: Math.round(bytes / 1024 / 1024),
  }),
);
