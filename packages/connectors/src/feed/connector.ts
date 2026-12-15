import { type CanonicalProduct, CsvFeedConfigSchema, HttpUrlSchema } from '@eshop-chat/contracts';
import { z } from 'zod';
import type { Connector, SyncContext } from '../connector.ts';
import { assertOk } from '../safe-fetch.ts';
import { parseCsvFeed } from './csv.ts';
import { parseGoogleTsvFeed, parseGoogleXmlFeed } from './google.ts';
import { parseHeurekaFeed, parseZboziFeed } from './heureka.ts';
import { parseJsonFeed } from './json.ts';
import type { FeedParseOptions, FeedSource } from './types.ts';

const common = {
  url: HttpUrlSchema,
  /** For feeds that do not state a currency. Default "CZK". */
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
};
export const FeedSourceConfigSchema = z.discriminatedUnion('format', [
  z.strictObject({
    ...common,
    format: z.enum(['heureka', 'zbozi', 'google-xml', 'google-tsv', 'json']),
  }),
  z.strictObject({ ...common, format: z.literal('csv'), csv: CsvFeedConfigSchema }),
]);
export type FeedSourceConfig = z.infer<typeof FeedSourceConfigSchema>;

/** Large Czech shops have feeds of several hundred megabytes. The parsers stream. */
const MAX_FEED_BYTES = 1_000_000_000;
const FEED_TIMEOUT_MS = 15 * 60_000;

function parse(
  config: FeedSourceConfig,
  source: FeedSource,
  options: FeedParseOptions,
): AsyncIterable<CanonicalProduct> {
  switch (config.format) {
    case 'heureka':
      return parseHeurekaFeed(source, options);
    case 'zbozi':
      return parseZboziFeed(source, options);
    case 'google-xml':
      return parseGoogleXmlFeed(source, options);
    case 'google-tsv':
      return parseGoogleTsvFeed(source, options);
    case 'json':
      return parseJsonFeed(source, options);
    case 'csv':
      return parseCsvFeed(source, config.csv, options);
  }
}

/** A product feed at a URL. Asks the server whether it changed, and downloads it only then. */
export const feedConnector: Connector<FeedSourceConfig> = {
  manifest: {
    id: 'feed',
    name: 'Product feed',
    capabilities: ['catalog'],
    configSchema: FeedSourceConfigSchema,
    auth: 'none',
  },
  async syncCatalog(context: SyncContext<FeedSourceConfig>) {
    const { config, state, signal } = context;
    await context.waitForHost(new URL(config.url).host, 1000);
    const response = await context.fetch(config.url, {
      headers: {
        ...(state?.etag ? { 'if-none-match': state.etag } : {}),
        ...(state?.lastModified ? { 'if-modified-since': state.lastModified } : {}),
      },
      maxBytes: MAX_FEED_BYTES,
      timeoutMs: FEED_TIMEOUT_MS,
      signal,
    });
    if (response.status === 304 && state) {
      response.discard();
      return { unchanged: true };
    }
    assertOk(response);
    const { etag, 'last-modified': lastModified } = response.headers;
    return {
      unchanged: false,
      nextState: { ...(etag ? { etag } : {}), ...(lastModified ? { lastModified } : {}) },
      items: parse(config, response.body, {
        language: context.language,
        updatedAt: context.now.toISOString(),
        ...(config.currency ? { currency: config.currency } : {}),
        onIssue: context.onIssue,
        signal,
      }),
    };
  },
};
