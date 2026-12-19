# 0011 Orders and customer identity

- Status: Accepted
- Date: 2026-12-19
- Decisions: guide v2 §6 B-10, §4.3 rule 6; owner approval of the B-10 plan on 2026-12-19 (the
  recommended choice for each open question)

## Context

Until B-10 the assistant could not see orders and sent shoppers to the shop's contact. B-10 adds order
status for the shopper who owns the order, without us holding the shop's order database: the shop
signs its signed-in customer in `EshopChat.init({ customer })`, and answers our signed calls to its
order-lookup webhook. Rule 6 (§4.3) says no order data without verification; the guide leaves the
signature format, the proof rules and the limits to this step.

## Decision

1. **One site secret per site**, `ssk_` + 32 random bytes in base64url, created with
   `pnpm --filter api site-secret <site key>` (the dashboard in B-12) and shown once. Stored in
   `sites.site_secret_encrypted` with the same AES-256-GCM box as source settings (bound to the site ID).
   The HMAC key is the UTF-8 bytes of the whole string, so every language signs the same way. The same
   secret signs both directions: one value for a merchant to keep, not two.
2. **Customer signature:** `hex(HMAC-SHA256(secret, id + "." + issuedAt))`, `issuedAt` in Unix seconds.
   Valid for 24 hours after `issuedAt`, with 5 minutes of clock difference into the future. The API
   checks it once, when the session starts, and puts the customer ID in the visitor token
   (`customer_id`); a refreshed token keeps it. Any failure is the same 403 `customer_not_verified`
   (the reason goes to the log, without the customer ID), so the secret cannot be probed. The widget then
   starts an anonymous session and warns in the console: a broken shop integration must not take the
   chat down. A saved chat belongs to one sign-in: after a log-out or another log-in the widget drops it.
3. **Webhook signature:** header `x-eshopchat-signature: t=<unix>,v1=hex(HMAC-SHA256(secret, t + "." +
   raw body))`, the scheme merchants know from Stripe. The shop rejects a timestamp more than 300 s away.
   Fixed inputs and outputs are in `docs/integration-guide/test-vectors.json`; our code and the PHP,
   JavaScript and Python examples are tested against them.
4. **The webhook call** goes through `createSafeFetch` (public addresses only; the demo shop's
   `127.0.0.1:5173` through `ORDER_LOOKUP_ALLOW_PRIVATE_HOSTS`, which must be empty in production),
   as a POST that never follows redirects, with a 5 s timeout and a 64 KB limit. The answer must be
   exactly `{ "order": CanonicalOrder | null }`: extra fields (a price, an address) fail the lookup
   instead of reaching the model, and so does an order with another number. Errors in the log list only
   paths, never values.
5. **Proof.** The agent's `get_order_status` sends the e-mail only if the shopper wrote it. The API
   uses that e-mail as the proof, or else the signed customer ID; with neither, the shop is not called
   and the model hears that it must ask for the e-mail. An order number alone is never enough. The shop
   answers `null` for a wrong number and a wrong proof alike, and so does the model's result: a wrong
   e-mail and an unknown number cannot be told apart.
6. **The tool exists only when it can work:** the site has the `orders` capability, an
   `orderLookupUrl` and a site secret, and the API has the order support (`createApp({ orders })`).
   Otherwise it is not offered to the model at all. `pnpm --filter api order-lookup <site key> <URL|off>`
   sets the URL and the capability.
7. **Limits** (ASSUMPTION, no number in the guide): 5 lookups per visitor per hour and 50 per site per
   hour (`RATE_LIMIT_ORDER_LOOKUPS_PER_VISITOR_HOUR`, `…_PER_SITE_HOUR`). Over a limit the shop is not
   called and the model hears "too many lookups". This makes guessing e-mails for a known order number
   slow, and protects the shop's server.
8. **Stored:** every lookup is a `tool_calls` row (status ok or error) with its arguments redacted, so
   neither the order number nor the e-mail is in it. The lookup result is not stored; the answer text
   is, as part of the conversation. A conversation of a signed customer stores
   `customer_ref = HMAC-SHA256(HKDF(SECRETS_ENCRYPTION_KEY, "hash:customer-ref"), tenantId + ":" + id)`,
   never the raw ID (data protection §6).
9. **The integration guide** (`docs/integration-guide/`) is generated where it can be: the JSON Schemas
   and `openapi.json` come from the Zod contracts (`pnpm --filter api integration-guide`), and a test
   fails when they differ from the code. The examples have no dependencies.

## Alternatives considered

- **A JWT from the shop instead of an HMAC:** more for a merchant to get right (algorithm, claims,
  library) for the same guarantee; a two-line HMAC works on any shop platform.
- **Separate secrets for the customer signature and the webhook:** cleaner key separation, but two
  values to manage, and both protect the same thing (this shop's orders). Kept as an option for a later
  contract version.
- **Order number plus postcode or phone as the proof:** shops do not all keep them, and the e-mail is
  what every shop has. A verified customer needs no proof at all.
- **Ignoring a bad customer signature silently:** the merchant would never learn that the integration
  is broken. Refusing it, and the widget falling back to anonymous, shows the error and keeps the chat.
- **The evaluation calling the demo server's webhook over HTTP:** the runner uses an in-process lookup
  with the same fixture instead, so a run needs no demo server; signing and HTTP are covered by tests.

## Consequences

- Merchants must keep the site secret on their server. Replacing it (`site-secret --replace`) breaks
  their signatures until they deploy the new one.
- A customer's sign-in lasts up to 24 hours in the chat, even after a log-out on another tab, until the
  widget sees the log-out on the next page.
- The `orders` evaluation cases (q043–q049) run in Track B; `order_verified` needs the demo shop seeded
  with `SECRETS_ENCRYPTION_KEY` set.
- New variables: `RATE_LIMIT_ORDER_LOOKUPS_PER_VISITOR_HOUR`, `RATE_LIMIT_ORDER_LOOKUPS_PER_SITE_HOUR`,
  `ORDER_LOOKUP_ALLOW_PRIVATE_HOSTS`. `SECRETS_ENCRYPTION_KEY` is now required by the API.
