# @eshop-chat/connectors

Connectors map a shop's data into the canonical models in `@eshop-chat/contracts`.

| Adapter | Gets | How |
|---|---|---|
| `feed` | Products | Downloads a feed; skips it when the server says it has not changed |
| `crawler` | Pages | Sitemap plus allowed paths, following robots.txt |
| `push` | Both | The shop sends items to the API (`apps/api/src/push.ts`) |

**A new adapter** is one folder, one line in `registry.ts`, and a test file that calls `testConnector()`
from `@eshop-chat/connectors/testkit` with recorded data. Two rules matter most:
- `items` must be complete. Throw if anything could not be read, because missing items get deleted.
- Use `context.fetch` for every request. It refuses private addresses and limits size and time.

## Feed parsers

| Function | Input |
|---|---|
| `parseHeurekaFeed` / `parseZboziFeed` | Heureka.cz/.sk and Zboží.cz XML (`SHOP`/`SHOPITEM`) |
| `parseGoogleXmlFeed` | Google Merchant XML: RSS `item` or Atom `entry`, `g:` namespace |
| `parseGoogleTsvFeed` | Google Merchant TSV, with a header row |
| `parseCsvFeed(source, config, opts)` | CSV with a column mapping (`CsvFeedConfigSchema`) |
| `parseJsonFeed` | Our NDJSON feed (`JsonFeedProductSchema`, one product per line) |

Every parser:
- **Streams.** It takes a Node Readable, a web ReadableStream or any (async) iterable of byte chunks,
  and returns `AsyncIterable<CanonicalProduct>`. There's no DOM: a 50,000-item feed (71 MB) peaks at
  about 115 MB RSS.
- **Yields one product per feed item.** Variants share `groupId`.
- **Normalises text.** HTML is turned into plain text, entities are decoded, and whitespace is
  collapsed. `contentHash` excludes `updatedAt`, so an unchanged product keeps its hash.
- **Handles encodings.** UTF-8 and UTF-16 (detected by BOM), or the encoding in the XML declaration
  (e.g. `windows-1250`).
- **Skips invalid items** and reports each through `onIssue`. Non-http(s) URLs count as invalid.
- **Throws `FeedParseError`** when the feed as a whole is unusable:
  - malformed or truncated XML;
  - an unsupported encoding;
  - not the expected feed at all: an empty body, an HTML error page, the wrong XML root element,
    missing required CSV/TSV columns, or an NDJSON file whose first line isn't JSON.

  Products yielded before the error are valid, but the feed is incomplete. **A sync must never
  delete products because they are missing from a feed that threw.**

```ts
import { createReadStream } from 'node:fs';
import { parseHeurekaFeed } from '@eshop-chat/connectors';

for await (const product of parseHeurekaFeed(createReadStream('feed.xml'), {
  language: 'cs',
  updatedAt: new Date().toISOString(),
  onIssue: (issue) => console.warn(issue),
})) {
  // upsert by (site_id, externalId) when product.contentHash changed
}
```

## Tests

`pnpm --filter @eshop-chat/connectors test`. Fixtures are in `test/fixtures/feed/`, written by hand
to the published specs. The S-02 demo feeds in `evals/fixtures/` are cross-checked against their JSON
snapshots. `test/memory/heureka-50k.ts` measures peak memory in a separate process.
