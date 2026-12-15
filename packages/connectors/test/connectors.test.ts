import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { crawlerConnector } from '../src/crawler/index.ts';
import { matchesPattern } from '../src/crawler/patterns.ts';
import { feedConnector } from '../src/feed/connector.ts';
import { classifyPage } from '../src/page-kind.ts';
import { pageFromPush, productFromPush, pushConnector } from '../src/push/index.ts';
import {
  collect,
  type Recording,
  replay,
  testConnector,
  testContext,
} from '../src/testkit/index.ts';
import { REPO_ROOT } from './helpers.ts';

const SHOP = 'https://demo-shop.example';
const DIR = join(REPO_ROOT, 'evals', 'fixtures', 'demo-shop');
const file = (name: string) => readFileSync(join(DIR, name), 'utf8');
interface PageEntry {
  file: string;
  path: string;
  title: string;
  kind: string;
}
const entries = JSON.parse(file('pages.json')) as PageEntry[];
const html = (body: string | Uint8Array, extra = {}) => ({
  headers: { 'content-type': 'text/html; charset=utf-8' },
  body,
  ...extra,
});

const feedUrl = `${SHOP}/feed.xml`;
const feed = { [feedUrl]: { headers: { etag: '"v1"' }, body: file('feed.xml') } };
const feedConfig = { url: feedUrl, format: 'heureka' as const };

const site: Recording = {
  [`${SHOP}/robots.txt`]: { body: file('site/robots.txt') },
  [`${SHOP}/sitemap.xml`]: { body: file('site/sitemap.xml') },
  ...Object.fromEntries(entries.map((e) => [`${SHOP}${e.path}`, html(file(e.file))])),
};
const crawlConfig = { siteUrl: SHOP, include: ['/*'], exclude: ['/', '/p/*'] };

const meta = { language: 'cs', now: new Date('2026-12-15T10:00:00Z') };
const pushed = {
  externalId: 'SKU/1',
  name: '  Boty  Trail ',
  description: '<p>Pro <b>bláto</b></p><script>x()</script>',
  url: `${SHOP}/p/boty`,
  price: { amount: 10, currency: 'CZK', vatIncluded: true },
  availability: 'in_stock',
};
const product = productFromPush(pushed, meta);
const page = pageFromPush(
  'doprava',
  { url: `${SHOP}/doprava`, title: 'Doprava', text: 'Text' },
  meta,
);

testConnector(feedConnector, { config: feedConfig, recording: feed });
testConnector(crawlerConnector, { config: crawlConfig, recording: site });
testConnector(pushConnector, {
  config: {},
  recording: {},
  receivesItems: [
    { kind: 'catalog', item: 'product' in product ? product.product : undefined },
    { kind: 'content', item: page },
  ],
});

describe('feed connector', () => {
  it('skips the download when the server says nothing changed', async () => {
    const first = await feedConnector.syncCatalog?.(testContext(feedConfig, replay(feed)));
    if (!first || first.unchanged) throw new Error('expected items');
    expect(first.nextState).toEqual({ etag: '"v1"' });
    const state = first.nextState ?? {};
    const again = testContext(feedConfig, replay(feed), { state });
    expect(await feedConnector.syncCatalog?.(again)).toEqual({ unchanged: true });
    const changed = { [feedUrl]: { ...feed[feedUrl], headers: { etag: '"v2"' } } };
    const third = await feedConnector.syncCatalog?.(
      testContext(feedConfig, replay(changed), { state }),
    );
    expect(third?.unchanged).toBe(false);
  });
});

describe('push', () => {
  it('cleans products like the JSON feed does', () => {
    expect(product).toMatchObject({
      product: { externalId: 'SKU/1', name: 'Boty Trail', description: 'Pro bláto' },
    });
  });

  it('explains what is wrong', () => {
    expect(productFromPush({ ...pushed, url: 'javascript:alert(1)', tenantId: 'x' }, meta)).toEqual(
      {
        error: expect.stringMatching(/url.*tenantId/s),
      },
    );
    expect(productFromPush(null, meta)).toHaveProperty('error');
  });
});

describe('crawler', () => {
  const crawl = async (recording: Recording, config: object, extra = {}) => {
    const calls: string[] = [];
    const parsed = crawlerConnector.manifest.configSchema.parse({ siteUrl: SHOP, ...config });
    const context = testContext(parsed, replay(recording, calls), extra);
    const result = await crawlerConnector.syncContent?.(context);
    if (!result) throw new Error('no result');
    const pages = await collect(result);
    return {
      pages,
      calls,
      issues: context.issues,
      paths: pages.map((p) => new URL(p.url).pathname),
    };
  };
  const robots = (body: string) => ({ [`${SHOP}/robots.txt`]: { body } });
  const long = 'Objednávky odesíláme každý pracovní den do 13:00. '.repeat(4);
  const simple = (text = long, title = 'Stránka') =>
    html(
      `<html lang="cs"><title>${title}</title><main><h1>${title}</h1><p>${text}</p></main></html>`,
    );

  it('reads the demo pages with title, kind, text and tables, without the menu', async () => {
    const { pages } = await crawl(site, crawlConfig);
    const got = pages.map((p) => [new URL(p.url).pathname, p.title, p.kind]);
    const listed = new Set(got.map(([path]) => path));
    const expected = entries
      .filter((e) => listed.has(e.path))
      .map((e) => [e.path, e.title, e.kind]);
    expect(got.length).toBeGreaterThanOrEqual(8);
    expect(got.sort()).toEqual(expected.sort());
    const shipping = pages.find((p) => p.kind === 'shipping');
    expect(shipping?.text).toContain('## Doprava po České republice');
    expect(shipping?.text).toContain('| Česká pošta – Balík Do ruky | 89 Kč | 1–2 pracovní dny |');
    expect(shipping?.text).not.toMatch(/Časté dotazy|fiktivní obchod/);
  });

  it('obeys robots.txt, also for the www address and for its own name', async () => {
    const urls = ['/a', '/b', '/c'].map(
      (p) => `<url><loc>https://www.demo-shop.example${p}</loc></url>`,
    );
    const pages = Object.fromEntries(
      ['a', 'b', 'c'].map((p) => [`https://www.demo-shop.example/${p}`, simple(long + p)]),
    );
    const sitemap = { [`${SHOP}/sitemap.xml`]: { body: `<urlset>${urls.join('')}</urlset>` } };
    const run = (text: string) =>
      crawl({ ...pages, ...sitemap, ...robots(text) }, { include: ['/*'] });
    expect((await run('User-agent: *\nDisallow: /b')).paths).toEqual(['/a', '/c']);
    expect(
      (await run('User-agent: *\nAllow: /\n\nUser-agent: EshopChatBot\nDisallow: /a')).paths,
    ).toEqual(['/b', '/c']);
    expect((await run('User-agent: *\nDisallow: /')).calls).not.toContain(
      'https://www.demo-shop.example/a',
    );
  });

  it('waits at least a second between requests and follows Crawl-delay', async () => {
    const waits: number[] = [];
    const waitForHost = async (_host: string, ms: number) => void waits.push(ms);
    const recording = { [`${SHOP}/a`]: simple() };
    await crawl(recording, { include: ['/a'] }, { waitForHost });
    expect(waits).toEqual([1000, 1000, 1000]);
    waits.length = 0;
    await crawl(
      { ...recording, ...robots('User-agent: *\nCrawl-delay: 3') },
      { include: ['/a'] },
      { waitForHost },
    );
    expect(waits.slice(1)).toEqual([3000, 3000]);
  });

  it('follows sitemap indexes and compressed sitemaps, but never to another host', async () => {
    const recording = {
      [`${SHOP}/sitemap.xml`]: {
        body: `<sitemapindex><sitemap><loc>${SHOP}/one.xml.gz</loc></sitemap><sitemap><loc>https://evil.example/s.xml</loc></sitemap><sitemap><loc>${SHOP}/sitemap.xml</loc></sitemap></sitemapindex>`,
      },
      [`${SHOP}/one.xml.gz`]: {
        body: gzipSync(
          `<urlset xmlns:image="i"><url><loc>${SHOP}/a?x=1&amp;y=2#top</loc><image:image><image:loc>${SHOP}/no</image:loc></image:image></url><url><loc>https://evil.example/a</loc></url></urlset>`,
        ),
      },
      [`${SHOP}/a?x=1&y=2`]: simple(),
    };
    const { pages, calls } = await crawl(recording, { include: ['/*'] });
    expect(pages.map((p) => p.externalId)).toEqual([`${SHOP}/a?x=1&y=2`]);
    expect(calls.filter((c) => c.includes('evil'))).toEqual([]);
  });

  it('works without a sitemap when exact paths are given, and fails without both', async () => {
    const recording = { [`${SHOP}/doprava`]: simple() };
    expect((await crawl(recording, { include: ['/doprava'] })).paths).toEqual(['/doprava']);
    await expect(crawl(recording, { include: ['/*'] })).rejects.toThrow('HTTP 404');
    const broken = { ...recording, [`${SHOP}/sitemap.xml`]: { body: '<html>Error</html>' } };
    await expect(crawl(broken, { include: ['/doprava'] })).rejects.toThrow('cannot be read');
  });

  it('tells a removed page from one that failed', async () => {
    const include = ['/ok', '/gone', '/home', '/down', '/empty', '/pdf', '/over'];
    const { paths, issues } = await crawl(
      {
        [`${SHOP}/ok`]: simple(),
        [`${SHOP}/home`]: { ...simple(), url: `${SHOP}/` },
        [`${SHOP}/down`]: { status: 500 },
        [`${SHOP}/empty`]: html('<div id="app"></div>'),
        [`${SHOP}/pdf`]: { headers: { 'content-type': 'application/pdf' }, body: '%PDF' },
      },
      { include, maxPages: 6 },
    );
    expect(paths).toEqual(['/ok']);
    expect(issues.map((i) => i.itemId)).toEqual([`${SHOP}/down`, `${SHOP}/empty`, `${SHOP}/over`]);
  });

  it('reads pages without a main section, with an accordion, and in windows-1250', async () => {
    const menu = '<div class="menu"><a href="/x">Menu</a></div>';
    const accordion = `<main><button>Jak dlouho trvá doručení?</button><div hidden>${long}</div><a href="/formular.html">Formulář</a> <a href="javascript:x()">Nic</a></main>`;
    const cp1250 = Buffer.concat([
      Buffer.from('<meta charset="windows-1250"><title>P'),
      Buffer.from([0xf8]),
      Buffer.from(`eprava</title><main>${'Text stranky o doprave zbozi. '.repeat(5)}</main>`),
    ]);
    const { pages } = await crawl(
      {
        [`${SHOP}/a`]: html(
          `<title>Doprava</title><body>${menu}<div class="text"><p>${long}</p><p>${long}</p></div></body>`,
        ),
        [`${SHOP}/b`]: html(accordion),
        [`${SHOP}/c`]: { headers: { 'content-type': 'text/html' }, body: cp1250 },
      },
      { include: ['/a', '/b', '/c'] },
    );
    expect(pages[0]?.text).toContain('Objednávky odesíláme');
    expect(pages[1]?.text).toContain('Jak dlouho trvá doručení?');
    expect(pages[1]?.text).toContain(`[Formulář](${SHOP}/formular.html) Nic`);
    expect(pages[2]?.title).toBe('Přeprava');
  });

  it('survives hostile HTML', async () => {
    const deep = '<div>'.repeat(480) + `<p>${long}</p>`.repeat(5000);
    const { issues, pages } = await crawl(
      { [`${SHOP}/deep`]: html(deep), [`${SHOP}/ok`]: simple() },
      { include: ['/deep', '/ok'] },
    );
    expect(issues.map((i) => i.itemId)).toEqual([`${SHOP}/deep`]);
    expect(pages.map((p) => p.url)).toEqual([`${SHOP}/ok`]);

    const many = ['/1', '/2', '/3', '/4'];
    const recording = Object.fromEntries(many.map((p) => [`${SHOP}${p}`, html(deep)]));
    await expect(crawl(recording, { include: many })).rejects.toThrow('take too long');
  }, 20_000);
});

it.each([
  ['/info/doprava', '/info/*', true],
  ['/info', '/info/*', false],
  ['/doprava', '/doprava', true],
  ['/doprava-a-platba', '/doprava', false],
  ['/cs/info/vraceni', '/*/info/*', true],
  ['/a.html', '/*.html', true],
  ['/ab', '/ab*b', false],
  ['/x(1)', '/x(*)', true],
])('matches %s against %s: %s', (path, pattern, expected) => {
  expect(matchesPattern(path, pattern)).toBe(expected);
});

it.each([
  ['/doprava-a-platba/', '', 'shipping'],
  ['/obchodni-podminky/', '', 'terms'],
  ['/podminky-ochrany-osobnich-udaju/', '', 'terms'],
  ['/refund_returns/', '', 'returns'],
  ['/a/123', 'Reklamační řád', 'returns'],
  ['/a/123', 'Často kladené otázky', 'faq'],
  ['/kontakty/', '', 'contact'],
  ['/blog/jak-vybrat-boty', 'Jak vybrat boty', 'other'],
  ['/%E0%A4%A', 'Platba', 'payment'],
])('classifies %s "%s" as %s', (path, title, kind) => {
  expect(classifyPage(`${SHOP}${path}`, title)).toBe(kind);
});
