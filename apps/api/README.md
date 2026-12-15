# Public chat API (B-03)

Used by the widget on the shop's pages. Answers come from a fake model until B-07.

## Run it

```bash
cp -n .env.example .env
docker compose -f infra/docker-compose.yml up -d --wait
pnpm --filter @eshop-chat/db migrate && pnpm --filter @eshop-chat/db seed
pnpm --filter api keys   # once
pnpm --filter api dev    # http://127.0.0.1:8787
```

## Endpoints

Schemas: `packages/contracts/src/chat.ts`. Every call needs the browser's `Origin` header, and it must be on
the site's allowlist.

| Endpoint | Sends | Returns |
|---|---|---|
| `POST /v1/chat/sessions` | `{ siteKey }` | `201 { token, expiresAt, site }` (30 minutes) |
| `POST /v1/chat/sessions/refresh` | Bearer token | `200 { token, expiresAt, site }`, same visitor |
| `POST /v1/chat/messages` | Bearer token, `{ conversationId?, text }` | AI SDK UI message stream v1 (SSE) |
| `POST /v1/chat/messages/{id}/feedback` | Bearer token, `{ feedback: "up" \| "down" \| null }` | `204` |

The stream's `start` part carries `messageMetadata.conversationId`; send it back to continue. Order of parts:
`start`, `text-*`, `data-products`, `source-url`, `finish`, `[DONE]`. A failed answer ends with
`{"type":"error","errorText":"answer_failed"}` instead of `finish`.

Errors before the stream: `{ error: { code, message } }`.

| Status | Code | Client should |
|---|---|---|
| 400, 413 | `invalid_request`, `payload_too_large` | Fix the input |
| 401 | `token_expired`, `invalid_token` | Start a new session |
| 403 | `origin_not_allowed`, `chat_unavailable` | Hide the chat |
| 404 | `conversation_not_found`, `message_not_found` | Start a new conversation |
| 429, 503 | `rate_limited`, `temporarily_unavailable` | Wait `Retry-After` seconds |

## Rules in the code

- Shop, site and visitor come only from the token. Extra body fields are dropped.
- An answer is stored as `pending`, then once as `complete`, `cancelled` or `error`. After a crash it stays
  `pending` and is left out of the history.
- Logs contain error types and codes, never messages, because database errors include what the shopper wrote.
- `Origin` can be forged outside a browser. It stops other websites, not scripts; those meet the rate limits
  here and the budget and bot checks in B-08.

## Push API (B-05)

For the shop's server, never a browser (no CORS). Create a key with `pnpm --filter api api-key <site key>`
and send it as `Authorization: Bearer sk_live_…`. IDs in the URL must be URL-encoded.

| Endpoint | Body | Answer |
|---|---|---|
| `PUT /v1/catalog/products/{externalId}` | Product (`PushProductSchema`) | `{ status: "added" \| "changed" \| "unchanged" }` |
| `DELETE /v1/catalog/products/{externalId}` | – | `204`, also if it does not exist |
| `POST /v1/catalog/products:batch` | `{ products: [{ externalId, … }] }`, at most 500 | Counts, plus `errors` for items that were not saved |
| `PUT /v1/content/{externalId}` | `{ url, title, text, kind? }`, text or Markdown | As for a product |
| `DELETE /v1/content/{externalId}` | – | `204` |

If a shop uses both a feed and push, the last change wins. A product deleted by push returns when a changed
feed still contains it.
