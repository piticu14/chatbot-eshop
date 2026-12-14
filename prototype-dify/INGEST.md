# Track A ingestion (A-03)

Syncs the demo shop's feed and policy pages into the local Dify (`HOSTING.md`, `MODELS.md`) through
the Knowledge API. Track A only: one shop, `https://demo-shop.example`.

```bash
cp prototype-dify/.env.example prototype-dify/.env   # owner pastes the Dify dataset API key
pnpm --filter prototype-dify ingest                  # feed + pages from evals/fixtures/demo-shop
pnpm --filter prototype-dify ingest --dry-run        # plan only, no writes
pnpm --filter prototype-dify ingest --only products --feed <feed.xml>
```

Other flags: `--pages <pages.json>`, `--allow-mass-delete`, `--no-wait` (don't wait for indexing).

## What ends up in Dify

| Knowledge base | Documents | Chunks | Settings |
|---|---|---|---|
| `demo-shop products` | 1 per product (variants grouped by `groupId`): 81 | 1 per document | voyage-4, hybrid search, rerank-2.5-lite, top-k 8 (A-04 tunes) |
| `demo-shop pages` | 1 per page: 14 | 1 per `##` section: 41 | same |

- **Product card** (Markdown, Czech labels): name, `Kód produktu` (the product key the evaluation
  dataset uses), brand, category path, price (`2290 Kč`), product URL, shared parameters, per-variant
  availability and a `Skladem:` summary, description. The description is shop data and passes through
  unchanged, including the poisoned HL-RUN text (the A-04 prompt handles it).
- **Page chunk:** `# <title>`, the page URL, then one section. Only `<main>` is converted (headings,
  paragraphs, lists, tables, links with absolute URLs, bold).
- **Chunking:** custom separator `§§§`. Dify's fixed splitter splits on the separator and **does not
  merge** pieces, so the General `\n\n` setting would make every paragraph (and every heading line) its
  own chunk. `remove_urls_emails` is off so product links stay.

## Sync rules

- State lives in Dify: document metadata `external_id` and `content_hash`. The hash covers the
  document name, text, language, chunking rule and a format version.
- Each run: create new, update changed (or previously failed), delete removed; documents without
  `external_id` and duplicates are deleted too (the knowledge bases belong to this script).
- **Guards:** all sources are read and validated before Dify is touched; a broken feed
  (`FeedParseError`) stops the run; an empty source is refused; deleting more than half of a
  knowledge base needs `--allow-mass-delete`; any URL outside `demo-shop.example` is refused.

## Done-when run (2026-12-14, local Dify 1.21.0)

| Run | Source | Result |
|---|---|---|
| 1 | original fixtures | products 81 create, pages 14 create; all indexed in ~50 s; 81 product chunks (1 per document, max 407 tokens), 41 page chunks (max 404 tokens) |
| 2 | same | 0 create / 0 update / 0 delete, 95 unchanged |
| 3 | changed copy: HL-450 899 → 949 Kč, PL-KDS removed, HL-600 added | 1 create (HL-600), 1 update (HL-450), 1 delete (PL-KDS), 79 unchanged; indexed chunk shows `Cena: 949 Kč` |
| 4 | original fixtures | 1 create (PL-KDS), 1 update (HL-450), 1 delete (HL-600); a further run: 95 unchanged |

Checked read-only in Dify's database: document and chunk counts, indexing status, metadata on all 95
documents.
