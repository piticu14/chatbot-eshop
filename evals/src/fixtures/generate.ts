/**
 * Generates the synthetic demo-shop fixtures (S-02):
 *   evals/fixtures/<shop>/feed.xml              Heureka XML feed (input for S-03 parser, A-03, B-05)
 *   evals/fixtures/<shop>/catalog.snapshot.json the same items as plain JSON (validator, parser tests)
 *   evals/fixtures/<shop>/site/sitemap.xml      from pages.json (for the B-05 crawler)
 *
 * Deterministic: the same source data always gives byte-identical output.
 * Run: pnpm --filter evals fixtures:generate
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BIKE_MODELS, BIKE_SHOP, DEMO_MODELS, DEMO_SHOP, type ModelSpec } from './catalog-data.ts';

export const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures');

interface ShopSpec {
  id: string;
  name: string;
  baseUrl: string;
  freeShippingFrom: number;
  delivery: readonly { id: string; price: number; codSurcharge: number }[];
}

/** One SHOPITEM, as written to the feed and the snapshot. */
export interface SnapshotItem {
  itemId: string;
  /** ITEMGROUP_ID for size variants, otherwise the ITEM_ID. Used as the product key in the dataset. */
  productKey: string;
  itemGroupId?: string;
  productName: string;
  description: string;
  url: string;
  imgUrl: string;
  priceVat: number;
  manufacturer: string;
  categoryText: string;
  categoryPath: string[];
  ean: string;
  /** Heureka DELIVERY_DATE: 0 = in stock, n = days to dispatch, YYYY-MM-DD = pre-order, '' = unknown. */
  deliveryDate: number | string;
  params: Record<string, string>;
}

/** mulberry32: small seeded PRNG so stock values are stable between runs. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** EAN-13 in the GS1 restricted-circulation range 20–29, so it never collides with real products. */
function ean13(n: number): string {
  const body = `2${String(n).padStart(11, '0')}`;
  const sum = [...body].reduce((s, d, i) => s + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return body + String((10 - (sum % 10)) % 10);
}

function slugify(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

const GENDER_LABEL: Record<string, string> = {
  pánské: 'pánské',
  dámské: 'dámské',
  unisex: 'unisex',
  dětské: 'dětské',
};

function describe(m: ModelSpec, color: string): string {
  if (m.descriptionOverride) return m.descriptionOverride;
  const facts = Object.entries(m.params)
    .map(([k, v]) => `${k}: ${v}`)
    .join(', ');
  const who = m.gender && m.gender !== 'dětské' ? ` Provedení ${GENDER_LABEL[m.gender]}.` : '';
  return `${m.brand} ${m.name}. ${m.blurb}${who} Barva ${color}. Parametry: ${facts}.`;
}

/**
 * Stock per variant. Mostly in stock; some dispatch later or unknown. A few explicit overrides keep
 * dataset questions meaningful (an in-stock filter must exclude something real).
 */
const STOCK_OVERRIDES: Record<string, number | string> = {
  'RB-TRX-BLK-42': 0,
  'RB-TRX-ORG-42': 10,
  'RB-TRXW-BLU-42': 0,
  'RB-WNT-42': 14,
  'RB-STM-42': 0,
  'HB-SNZ-42': 0,
  'JK-STM-RED-M': 0,
  'JK-STM-BLK-M': 5,
  'BP-DAY30': 0,
  'BP-TRK45': 0,
  'TN-DUO2': 0,
  'TN-LITE2': 7,
  'SB-WNT': 0,
  'SB-DWN10': 0,
  'HL-RUN': 0,
};

function buildItems(shop: ShopSpec, models: ModelSpec[], seed: number): SnapshotItem[] {
  const rand = rng(seed);
  const items: SnapshotItem[] = [];
  let eanCounter = seed * 1000;
  for (const m of models) {
    const colorEntries = Object.entries(m.colors);
    for (const [color, colorCode] of colorEntries) {
      const groupKey = colorEntries.length > 1 ? `${m.code}-${colorCode}` : m.code;
      const sizes = m.sizes ?? [undefined];
      const slug = slugify(`${m.brand} ${m.name} ${colorEntries.length > 1 ? color : ''}`);
      for (const size of sizes) {
        const itemId = size === undefined ? groupKey : `${groupKey}-${size}`;
        const r = rand();
        let deliveryDate: number | string = r < 0.8 ? 0 : r < 0.9 ? 3 : r < 0.97 ? 10 : '';
        if (m.preorderDate) deliveryDate = m.preorderDate;
        const override = STOCK_OVERRIDES[itemId];
        if (override !== undefined) deliveryDate = override;

        const params: Record<string, string> = { Barva: color };
        if (size !== undefined) params.Velikost = size;
        if (m.gender) params['Pohlaví'] = m.gender;
        Object.assign(params, m.params);

        const genderInName = m.gender === 'pánské' || m.gender === 'dámské' ? ` ${m.gender}` : '';
        const sizeInName = size !== undefined ? `, vel. ${size}` : '';
        items.push({
          itemId,
          productKey: size === undefined ? itemId : groupKey,
          ...(size !== undefined ? { itemGroupId: groupKey } : {}),
          productName: `${m.brand} ${m.name}${genderInName}, ${color}${sizeInName}`,
          description: describe(m, color),
          url: `${shop.baseUrl}/p/${slug}${size !== undefined ? `?velikost=${encodeURIComponent(size)}` : ''}`,
          imgUrl: `${shop.baseUrl}/img/${groupKey.toLowerCase()}.jpg`,
          priceVat: m.price,
          manufacturer: m.brand,
          categoryText: ['Heureka.cz', ...m.category].join(' | '),
          categoryPath: m.category,
          ean: ean13(++eanCounter),
          deliveryDate,
          params,
        });
      }
    }
  }
  return items;
}

function esc(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function toFeedXml(shop: ShopSpec, items: SnapshotItem[]): string {
  const out: string[] = ['<?xml version="1.0" encoding="utf-8"?>', '<SHOP>'];
  for (const it of items) {
    out.push('  <SHOPITEM>');
    out.push(`    <ITEM_ID>${esc(it.itemId)}</ITEM_ID>`);
    out.push(`    <PRODUCTNAME>${esc(it.productName)}</PRODUCTNAME>`);
    out.push(`    <PRODUCT>${esc(it.productName)}</PRODUCT>`);
    out.push(`    <DESCRIPTION>${esc(it.description)}</DESCRIPTION>`);
    out.push(`    <URL>${esc(it.url)}</URL>`);
    out.push(`    <IMGURL>${esc(it.imgUrl)}</IMGURL>`);
    out.push(`    <PRICE_VAT>${it.priceVat}</PRICE_VAT>`);
    out.push('    <VAT>21%</VAT>');
    out.push(`    <MANUFACTURER>${esc(it.manufacturer)}</MANUFACTURER>`);
    out.push(`    <CATEGORYTEXT>${esc(it.categoryText)}</CATEGORYTEXT>`);
    out.push(`    <EAN>${it.ean}</EAN>`);
    out.push(`    <DELIVERY_DATE>${it.deliveryDate}</DELIVERY_DATE>`);
    if (it.itemGroupId) out.push(`    <ITEMGROUP_ID>${esc(it.itemGroupId)}</ITEMGROUP_ID>`);
    for (const [name, val] of Object.entries(it.params)) {
      out.push(`    <PARAM><PARAM_NAME>${esc(name)}</PARAM_NAME><VAL>${esc(val)}</VAL></PARAM>`);
    }
    for (const d of shop.delivery) {
      const price = it.priceVat >= shop.freeShippingFrom ? 0 : d.price;
      out.push(
        `    <DELIVERY><DELIVERY_ID>${d.id}</DELIVERY_ID><DELIVERY_PRICE>${price}</DELIVERY_PRICE>` +
          `<DELIVERY_PRICE_COD>${price + d.codSurcharge}</DELIVERY_PRICE_COD></DELIVERY>`,
      );
    }
    out.push('  </SHOPITEM>');
  }
  out.push('</SHOP>', '');
  return out.join('\n');
}

export interface PageEntry {
  id: string;
  file: string;
  path: string;
  title: string;
  kind: 'shipping' | 'returns' | 'payment' | 'contact' | 'faq' | 'terms' | 'other';
  language: 'cs' | 'en';
}

function toSitemap(shop: ShopSpec, pages: PageEntry[]): string {
  const urls = pages.map((p) => `  <url><loc>${esc(shop.baseUrl + p.path)}</loc></url>`);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    '</urlset>',
    '',
  ].join('\n');
}

export function loadPages(shopDir: string): PageEntry[] {
  return JSON.parse(readFileSync(join(shopDir, 'pages.json'), 'utf8')) as PageEntry[];
}

export function loadSnapshot(shopDir: string): SnapshotItem[] {
  return JSON.parse(readFileSync(join(shopDir, 'catalog.snapshot.json'), 'utf8')) as SnapshotItem[];
}

function generate(shop: ShopSpec, models: ModelSpec[], folder: string, seed: number): void {
  const dir = join(FIXTURES_DIR, folder);
  mkdirSync(join(dir, 'site'), { recursive: true });
  const items = buildItems(shop, models, seed);
  writeFileSync(join(dir, 'feed.xml'), toFeedXml(shop, items));
  writeFileSync(join(dir, 'catalog.snapshot.json'), `${JSON.stringify(items, null, 2)}\n`);
  writeFileSync(join(dir, 'site', 'sitemap.xml'), toSitemap(shop, loadPages(dir)));
  const groups = new Set(items.map((i) => i.productKey)).size;
  console.log(`${folder}: ${items.length} feed items, ${groups} products, ${models.length} models`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  generate(DEMO_SHOP, DEMO_MODELS, 'demo-shop', 1);
  generate(BIKE_SHOP, BIKE_MODELS, 'demo-shop-b', 2);
}
