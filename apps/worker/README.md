# Worker (B-05)

Keeps each shop's products and pages current. It looks for due sources once a minute and runs them.

## Try it

```bash
pnpm --filter api keys   # once: fills SECRETS_ENCRYPTION_KEY in .env
pnpm demo:sync           # run it twice: the second time adds and changes nothing
```

## Sources

Until the dashboard exists (B-12), sources are managed by command:

```bash
pnpm --filter worker source list --site pk_live_…
pnpm --filter worker source add --site pk_live_… --connector feed --schedule 6h \
  --config '{"url":"https://shop.cz/heureka.xml","format":"heureka"}'
pnpm --filter worker source add --site pk_live_… --connector crawler --schedule 1d \
  --config '{"siteUrl":"https://shop.cz","include":["/doprava","/info/*"]}'
pnpm --filter worker source sync --site pk_live_… --id src_…
```

Feed formats: `heureka`, `zbozi`, `google-xml`, `google-tsv`, `csv` (needs a column mapping) and `json`.
Crawler patterns: `*` is any text. A path without `*` is read even if the sitemap does not list it.

## Rules

- **Deleting:** only after a complete sync, and only items this source added. A failed download, a broken
  feed or an unreadable page deletes nothing.
- **Over half missing:** new data is saved, nothing is deleted, and the source is marked `held`. Check the
  shop, then run `source sync … --confirm-deletions`.
- **Writing:** only items whose content changed. `indexed_at` becomes NULL for the search index (B-06).
- **Retries:** three attempts with growing pauses, then the next scheduled time.
- **Network:** public addresses only, checked on every redirect. At most one request per second to a host,
  or slower if robots.txt says so.

Logs name IDs and error types, never addresses or shop data. The reason for a failure is in `last_message`.
