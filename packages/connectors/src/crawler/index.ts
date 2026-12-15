import { type CanonicalPage, CanonicalPageSchema, HttpUrlSchema } from '@eshop-chat/contracts';
import robotsParser from 'robots-parser';
import { z } from 'zod';
import { type Connector, SourceError, type SyncContext } from '../connector.ts';
import { pageContentHash } from '../page.ts';
import { classifyPage } from '../page-kind.ts';
import { assertOk, FetchError, readAll, USER_AGENT } from '../safe-fetch.ts';
import { decodeHtml, extractPage } from './extract.ts';
import { matchesPattern } from './patterns.ts';
import { parseSitemap } from './sitemap.ts';
import { isTimeLimitError, withTimeLimit } from './time-limit.ts';

const PathPatternSchema = z.string().startsWith('/').max(500);

export const CrawlerConfigSchema = z.strictObject({
  /** Any page of the shop. Only this host is crawled, with or without `www.`. */
  siteUrl: HttpUrlSchema,
  /** Default: the sitemaps named in robots.txt, or /sitemap.xml. */
  sitemapUrls: z.array(HttpUrlSchema).max(20).default([]),
  /**
   * Paths to read, where `*` is any text. Required, so that product pages are not crawled by
   * accident. A path without `*` is read even if the sitemap does not list it.
   */
  include: z.array(PathPatternSchema).min(1).max(200),
  exclude: z.array(PathPatternSchema).max(200).default([]),
  maxPages: z.int().min(1).max(2000).default(200),
});
export type CrawlerConfig = z.infer<typeof CrawlerConfigSchema>;

const MIN_INTERVAL_MS = 1000;
const MAX_INTERVAL_MS = 10_000;
const TIMEOUT_MS = 30_000;
const MAX_PAGE_BYTES = 3_000_000;
/** A normal page takes a few milliseconds. */
const MAX_PARSE_MS = 2000;
const MAX_SLOW_PAGES = 3;
const MAX_ROBOTS_BYTES = 1_000_000;
const MAX_SITEMAP_BYTES = 50_000_000;
const MAX_SITEMAPS = 50;
/** Less text than this is an error page or a page built by JavaScript. */
const MIN_PAGE_TEXT = 20;

const bareHost = (url: URL) => url.host.replace(/^www\./, '');

export const crawlerConnector: Connector<CrawlerConfig> = {
  manifest: {
    id: 'crawler',
    name: 'Website pages',
    capabilities: ['content'],
    configSchema: CrawlerConfigSchema,
    auth: 'none',
  },
  async syncContent(context) {
    const site = new URL(context.config.siteUrl);
    const robots = await loadRobots(context, site);
    const interval = Math.min(
      MAX_INTERVAL_MS,
      Math.max(MIN_INTERVAL_MS, (robots.getCrawlDelay(USER_AGENT) ?? 0) * 1000),
    );
    const crawl: Crawl = {
      context,
      allowed: (url) =>
        isAllowed(context.config, site, url) &&
        // Asked for the host robots.txt came from, so the rules also cover the `www.` variant.
        !robots.isDisallowed(new URL(url.pathname + url.search, site).href, USER_AGENT),
      get: async (url, maxBytes) => {
        await context.waitForHost(url.host, interval);
        return context.fetch(url.href, { maxBytes, timeoutMs: TIMEOUT_MS, signal: context.signal });
      },
    };
    const urls = await listPages(crawl, site, robots.getSitemaps());
    return { unchanged: false, items: readPages(crawl, urls) };
  },
};

interface Crawl {
  context: SyncContext<CrawlerConfig>;
  allowed: (url: URL) => boolean;
  get: (url: URL, maxBytes: number) => ReturnType<SyncContext<CrawlerConfig>['fetch']>;
}

function isAllowed(config: CrawlerConfig, site: URL, url: URL): boolean {
  if (!/^https?:$/.test(url.protocol) || bareHost(url) !== bareHost(site)) return false;
  const path = url.pathname + url.search;
  const matches = (pattern: string) =>
    matchesPattern(path, pattern) || matchesPattern(url.pathname, pattern);
  return config.include.some(matches) && !config.exclude.some(matches);
}

/** RFC 9309: no robots.txt (4xx) allows everything; if it cannot be read, nothing may be crawled. */
async function loadRobots(context: SyncContext<CrawlerConfig>, site: URL) {
  const url = new URL('/robots.txt', site);
  await context.waitForHost(url.host, MIN_INTERVAL_MS);
  const response = await context.fetch(url.href, {
    maxBytes: MAX_ROBOTS_BYTES,
    timeoutMs: TIMEOUT_MS,
    signal: context.signal,
  });
  if (response.status >= 400 && response.status < 500) {
    response.discard();
    return robotsParser(url.href, '');
  }
  assertOk(response);
  return robotsParser(url.href, new TextDecoder().decode(await readAll(response)));
}

async function listPages(crawl: Crawl, site: URL, fromRobots: string[]): Promise<URL[]> {
  const { config } = crawl.context;
  const exact = config.include.filter((p) => !p.includes('*')).map((p) => new URL(p, site));
  const chosen = config.sitemapUrls.length > 0 ? config.sitemapUrls : fromRobots;
  const queue = chosen.length > 0 ? [...chosen] : [new URL('/sitemap.xml', site).href];

  const found = new Map<string, URL>();
  const add = (url: URL) => {
    url.hash = '';
    if (crawl.allowed(url)) found.set(url.href, url);
  };
  exact.forEach(add);

  const seen = new Set<string>();
  while (queue.length > 0) {
    const url = URL.parse(queue.shift() ?? '', site);
    // Another host is a merchant's mistake or a trick to make us call somebody else.
    if (!url || seen.has(url.href) || bareHost(url) !== bareHost(site)) continue;
    if (seen.size >= MAX_SITEMAPS) throw new SourceError(`More than ${MAX_SITEMAPS} sitemaps`);
    seen.add(url.href);
    const response = await crawl.get(url, MAX_SITEMAP_BYTES);
    if (response.status === 404 && chosen.length === 0 && exact.length > 0) {
      response.discard();
      continue;
    }
    assertOk(response);
    const bytes = await readAll(response);
    let sitemap: ReturnType<typeof parseSitemap>;
    try {
      sitemap = parseSitemap(bytes);
    } catch (cause) {
      throw new SourceError(`The sitemap ${url.pathname} cannot be read`, { cause });
    }
    queue.push(...sitemap.sitemaps);
    for (const page of sitemap.pages) {
      const parsed = URL.parse(page, url);
      if (parsed) add(parsed);
    }
  }
  return [...found.values()];
}

async function* readPages(crawl: Crawl, urls: URL[]): AsyncGenerator<CanonicalPage> {
  const { config, onIssue, signal } = crawl.context;
  const finalUrls = new Set<string>();
  let slowPages = 0;
  for (const [index, url] of urls.entries()) {
    signal.throwIfAborted();
    if (index >= config.maxPages) {
      onIssue({ code: 'page_limit', message: 'Over the page limit', itemId: url.href });
      continue;
    }
    try {
      const page = await readPage(crawl, url);
      // Two addresses that redirect to one page would repeat its text.
      if (!page || finalUrls.has(page.url)) continue;
      finalUrls.add(page.url);
      yield page;
    } catch (error) {
      if (signal.aborted) throw error;
      if (isTimeLimitError(error) && ++slowPages >= MAX_SLOW_PAGES) {
        throw new SourceError('Too many pages take too long to read', { cause: error });
      }
      onIssue({
        code: 'page_unreadable',
        message: error instanceof FetchError ? error.message : 'The page cannot be read',
        itemId: url.href,
      });
    }
  }
}

/** Undefined: the page is gone or is not a page we may use. Throws if it exists but is unreadable. */
async function readPage(crawl: Crawl, url: URL): Promise<CanonicalPage | undefined> {
  const response = await crawl.get(url, MAX_PAGE_BYTES);
  const finalUrl = new URL(response.url);
  const type = response.headers['content-type'];
  // A removed page often redirects to the home page, which must not be stored in its place.
  const usable = crawl.allowed(finalUrl) && (!type || /html/i.test(type));
  if (response.status === 404 || response.status === 410 || (response.status < 300 && !usable)) {
    response.discard();
    return undefined;
  }
  assertOk(response);
  const html = decodeHtml(await readAll(response), type);
  const { title, text, language } = withTimeLimit(MAX_PARSE_MS, () =>
    extractPage(html, finalUrl.href),
  );
  if (text.length < MIN_PAGE_TEXT) throw new FetchError('http', 'The page has no readable text');
  const page = {
    // The listed address, so the ID stays the same when a redirect changes.
    externalId: url.href,
    url: finalUrl.href,
    title: title ?? finalUrl.pathname,
    kind: classifyPage(finalUrl.href, title ?? ''),
    text,
    language: language ?? crawl.context.language,
  };
  return CanonicalPageSchema.parse({
    ...page,
    updatedAt: crawl.context.now.toISOString(),
    contentHash: pageContentHash(page),
  });
}
