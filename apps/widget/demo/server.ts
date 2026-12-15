import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

/**
 * `pnpm demo`: the fixture shop (evals/fixtures/demo-shop) with the real widget script, on
 * http://127.0.0.1:5173. The fixture files stay unchanged; design, products and script are added here.
 */
const PORT = 5173;
const SHOP = fileURLToPath(new URL('../../../evals/fixtures/demo-shop/', import.meta.url));
const WIDGET = fileURLToPath(new URL('../dist/widget.js', import.meta.url));

interface Item {
  productKey: string;
  productName: string;
  description: string;
  url: string;
  priceVat: number;
  deliveryDate: number | string | null;
}
const catalogue = JSON.parse(readFileSync(`${SHOP}catalog.snapshot.json`, 'utf8'));
const items: Item[] = Array.isArray(catalogue) ? catalogue : catalogue.items;
/** One entry per product page; sizes of one product share a path. */
const products = new Map<string, Item>();
for (const item of items) {
  const { pathname } = new URL(item.url);
  if (!products.has(pathname)) products.set(pathname, item);
}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c,
  );
const price = (item: Item) => `${item.priceVat.toLocaleString('cs-CZ')} Kč`;
const title = (item: Item) => escapeHtml(item.productName.replace(/, vel\..*$/, ''));
const picture = (key: string) => {
  const hue = [...key].reduce((sum, c) => sum + c.charCodeAt(0) * 7, 0) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="hsl(${hue} 45% 90%)"/><path d="M20 160 78 70l32 44 18-24 52 70Z" fill="hsl(${hue} 40% 45%)"/><circle cx="148" cy="52" r="15" fill="hsl(${hue} 60% 65%)"/></svg>`;
};

const STYLE = `<style>
  body { margin: 0; font: 16px/1.6 Georgia, serif; color: #26332b; background: #faf8f3; }
  header { background: #22402f; color: #fff; padding: 14px 24px; } header .logo { font-size: 24px; margin: 0 0 4px; }
  header a { color: #dbe9df; margin-right: 12px; } main { max-width: 1000px; margin: 0 auto; padding: 24px; }
  footer { padding: 24px; border-top: 1px solid #ddd6c8; color: #5d665f; font-size: 14px; }
  .shop { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 18px; padding: 0; list-style: none; }
  .shop li { background: #fff; border: 1px solid #e4dece; padding: 12px; } .shop img, .detail img { width: 100%; display: block; }
  .detail { display: grid; grid-template-columns: minmax(0, 320px) 1fr; gap: 28px; } #cart { float: right; }
  @media (max-width: 640px) { .detail { grid-template-columns: 1fr; } }
</style>`;
const SCRIPTS = `<script src="/widget.js" data-site-key="pk_live_demo_local" data-api-url="http://127.0.0.1:8787" data-accent="#22402f"></script>
<script>
  // The shop's own cart code: the widget only says what the shopper clicked.
  const cart = document.getElementById('cart');
  const show = () => { cart.textContent = 'Košík: ' + (sessionStorage.getItem('cart') || 0); };
  show();
  EshopChat.on('add_to_cart', ({ quantity }) => {
    sessionStorage.setItem('cart', Number(sessionStorage.getItem('cart') || 0) + quantity);
    show();
  });
</script>`;

function page(html: string): string {
  return html
    .replace('</head>', `${STYLE}</head>`)
    .replace('<header>', '<header><strong id="cart"></strong>')
    .replace('</body>', `${SCRIPTS}</body>`);
}

const home = readFileSync(`${SHOP}site/index.html`, 'utf8');
const withMain = (main: string) =>
  home.replace(/<main>[\s\S]*<\/main>/, () => `<main>${main}</main>`);
const card = ([path, item]: [string, Item]) =>
  `<li><a href="${path}"><img src="/img/${encodeURIComponent(item.productKey.toLowerCase())}.jpg" alt="">${title(item)}</a><br><strong>${price(item)}</strong></li>`;

function render(path: string): { type: string; body: string | Buffer } | undefined {
  if (path === '/widget.js') return { type: 'text/javascript', body: readFileSync(WIDGET) };
  const image = path.match(/^\/img\/([\w-]+)\.jpg$/)?.[1];
  if (image) return { type: 'image/svg+xml', body: picture(image.toUpperCase()) };
  // Feed, sitemap and robots.txt for `pnpm demo:sync`, with this server's address in the links.
  const source = {
    '/feed.xml': 'feed.xml',
    '/sitemap.xml': 'site/sitemap.xml',
    '/robots.txt': 'site/robots.txt',
  }[path];
  if (source) {
    const body = readFileSync(`${SHOP}${source}`, 'utf8').replaceAll(
      'https://demo-shop.example',
      `http://127.0.0.1:${PORT}`,
    );
    return { type: path.endsWith('.xml') ? 'application/xml' : 'text/plain', body };
  }
  const html = 'text/html; charset=utf-8';
  if (path === '/') {
    const list = [...products].slice(0, 12).map(card).join('');
    return {
      type: html,
      body: page(
        withMain(`<h1>Výbava na běh, turistiku a kempování</h1><ul class="shop">${list}</ul>`),
      ),
    };
  }
  const item = products.get(path);
  if (item) {
    return {
      type: html,
      body: page(
        withMain(
          `<div class="detail"><img src="/img/${encodeURIComponent(item.productKey.toLowerCase())}.jpg" alt=""><div><h1>${title(item)}</h1><p>${escapeHtml(item.description)}</p><p><strong>${price(item)}</strong></p></div></div>`,
        ),
      ),
    };
  }
  // Only plain page names, so a request can never leave the fixture folder.
  if (/^(\/[a-z0-9-]+){1,2}$/.test(path) && existsSync(`${SHOP}site${path}.html`)) {
    return { type: html, body: page(readFileSync(`${SHOP}site${path}.html`, 'utf8')) };
  }
  return undefined;
}

createServer((request, response) => {
  const result = render(new URL(request.url ?? '/', 'http://localhost').pathname);
  response.writeHead(result ? 200 : 404, {
    'content-type': result?.type ?? 'text/plain',
    'cache-control': 'no-store',
  });
  response.end(result?.body ?? 'Not found');
}).listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Demo shop: http://127.0.0.1:${PORT}   (stop with Ctrl+C)\n`);
});
