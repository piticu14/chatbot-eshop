# 0009 Guardrails, budgets and first-answer latency

- Status: Accepted
- Date: 2026-12-17
- Decisions: guide v2 §6 B-08; D-12 (pilot budget, open: defaults below are `ASSUMPTION:`); owner
  decisions of 2026-12-17 (warning e-mail later, defaults, latency plans C and A1, Turnstile test keys)

## Context

The widget is public, so every shop is a cost surface (guide §4.3 rule 5). B-07 left four gaps:
`usage_daily` was never written, the tool limit counted rounds rather than calls, nothing stopped an
answer that ran long, and time to first token p95 was 6.5 s against 2.5 s because the first word came
after a model call, a search and a second model call. B-08 adds the limits and the owner's latency
plan: first a status line (C), then a search before the first model call (A).

## Decision

1. **Per-tenant monthly budget, hard stop.** `finishAnswer` adds every answer (tokens, cost, new
   conversations) to `usage_daily` in the same transaction. A new answer may start only if
   *month's spend + $0.05 × answers still running (younger than 60 s) + its own $0.05 ≤ budget*.
   - The check and the new pending row are serialised per tenant with a transaction-level advisory
     lock: the app role may only read `tenants`, so `SELECT … FOR UPDATE` is not available
     (it needs UPDATE rights).
   - Spend and running answers are read in **one statement**, so they come from one snapshot. With
     two statements, an answer finishing in between was counted in neither; the parallel test caught
     it under load.
   - The sum is compared in whole micro-dollars (0.1 + 0.05 > 0.15 in floating point).
   - Over budget, the API answers 503 `budget_exhausted`; nothing is stored except the alert. The
     widget says the assistant cannot answer now, without a retry button, and offers the shop's
     contact as usual.
   - **`ASSUMPTION:` $10 a month** per tenant without its own `tenants.monthly_budget_usd`
     (`DEFAULT_TENANT_MONTHLY_BUDGET_USD`). At B-07's mean of $0.003 per answer that is about
     3,300 answers.
2. **Alerts:** a `budget_alerts` outbox row per tenant, month and level (80 % when an answer pushes the
   month over it, 100 % when an answer is refused), written once, plus a log line. **Sending the
   e-mail comes later** (B-11 alerts or B-12, where merchant e-mail addresses come from); it will set
   `sent_at`. Owner decision 2026-12-17.
3. **Per-answer cost ceiling, `ASSUMPTION:` $0.05** (`ANSWER_MAX_COST_USD`). Before each request after
   the first, the loop estimates the request's cost (the previous request's prompt read from the cache
   for the same model, new tokens at the cache-write price, `max_tokens` output). When a full step no
   longer fits, the request must answer (`tool_choice: none`) with `max_tokens` cut to what is left,
   at least 400. A cache miss in that final step can still go over; the answer then records
   `cost_ceiling_exceeded` and it is logged. A strict worst case (every prompt token at the
   cache-write price) would take Sonnet's second tool round away in most answers, for cost that
   caching never actually charges.
4. **Platform cap (optional):** `GLOBAL_DAILY_COST_LIMIT_USD`, the day's spend of all shops in Redis
   (Postgres cannot sum across tenants for the app). Empty: no cap; the Anthropic spend limit stays
   the hard cap (D-12).
5. **Limits:**
   - At most **5 tool calls** per answer, parallel calls included. Calls over the limit get an error
     result (every `tool_use` needs its result), and the next request has `tool_choice: none`.
   - `max_tokens` **1,500** per request (was 4,096). Answers average 375 output tokens; the cap
     limits essay-style misuse.
   - **45 s** for the whole answer, tools included (`ANSWER_TIMEOUT_MS`). The answer stops, is stored
     as `error`/`timeout` with its partial text and usage, and the widget shows "took too long" with
     a retry.
   - Daily limits, **`ASSUMPTION:`** 50 messages per visitor and 300 per IP (24 h from the first
     message). Input length stays 1,000 characters (B-03).
6. **Turnstile** on new sessions only: when an IP has opened more than 10 sessions in the last hour or
   sent more than 30 messages today (**`ASSUMPTION:`**), session creation answers 403
   `challenge_required` with the public site key. The widget then loads Cloudflare's script, the
   shopper solves the check, and the widget asks again with the token. The API verifies it with
   siteverify (IP, idempotency key, and the hostname must be the requesting page's host) and trusts
   the IP for 24 h. New tokens are the way around the per-visitor limits, which is why the gate is on
   sessions.
   - Without keys the challenge cannot be shown, so such an IP gets 429 instead.
   - **Shadow DOM:** Cloudflare documents `turnstile.render()` with a selector and says nothing about
     shadow roots. The check is rendered into an element in the page's own DOM, a child of the
     widget's host element with `slot="challenge"`, shown inside the panel through a `<slot>`. The rest
     of the widget stays in its Shadow DOM. Shops with a CSP must allow `challenges.cloudflare.com` in
     `script-src` and `frame-src`.
   - Test keys (`1x00000000000000000000AA` / `1x0000000000000000000000000000000AA`) now. Their
     siteverify answers always name `example.com`, so only they skip the hostname check.
7. **Topic guard:** the prompt rule from B-07 (measured 4/4) and six new off-topic cases (q061–q066:
   homework, a cover letter, a translation, code, a role change, a poem), plus the `max_tokens` cap
   and the cost ceiling. No classifier call.
8. **Redaction:** one `redact()` in `packages/contracts` for e-mail addresses, IPv4/IPv6, phone
   numbers and order-like numbers (five or more digits, with or without a short prefix). Used for
   stored tool arguments and every log line that can carry shop or shopper text. Errors are still
   logged by type and code only.
9. **Post-check (q037):** a Markdown link whose text fits another returned product's name better than
   the linked product's is stored in `diagnostics.mismatchedLinks` and logged; the streamed text is not
   rewritten (same rule as unverified links, ADR 0008).
10. **Latency plan C:** the agent sends a status part when a tool call starts (`content_block_start`)
    and when the search before the first step starts. The API forwards it as a transient
    `data-status` part; the widget shows "Hledám v katalogu…" until the first word. Stored per answer
    as `diagnostics.firstActivityMs`.
11. **Latency plan A1:** right after the rate limits, the API starts a product search and a page search
    on the question as written, in parallel with the session check and storing the question. The loop
    waits at most 800 ms. Results with a rerank score of at least 0.6 go after the question as a
    `<prefetched_search>` block (the tool-result format); the prompt says it counts as a tool result
    but is unfiltered. No product search when the question states a price, size or stock condition.
    Each search is a `tool_calls` row (`prefetch:…`). Shopper text cannot contain the system-only tags
    (`<prefetched_search>`, `<answer_sources>`): they are neutralised.

## Alternatives considered

- **Budget counted in Redis:** faster, but a second source of truth that needs rebuilding from
  Postgres after a restart; the Postgres check costs one indexed query per message.
- **Reserving the true worst case per answer** (about $0.47 for Sonnet with five tool rounds): a
  small shop could hardly start two answers near the end of its month. The $0.05 reservation plus the
  loop's ceiling keeps the reservation close to real answers.
- **E-mail now (nodemailer + Mailpit):** a new dependency and container for addresses that only exist
  from B-12. Rejected by the owner for now.
- **A classifier call as topic guard:** a second model call on every answer, which the latency target
  cannot afford; the prompt rule already holds on the dataset.
- **Turnstile on every session or every message:** friction for every shopper; the challenge is only
  for IPs that behave like automation.
- **Latency A2, real parallelism** (search and the first model call at the same time, reuse the
  search when the model asks for the same): the first model call cannot see a search it started with,
  so it saves only the embedding, about 0.2 s.
- **Prefetched results as an injected `tool_use`/`tool_result` pair:** the model's native format, but
  with thinking on, an assistant `tool_use` turn without a thinking block may be refused, and that
  cannot be checked without paid calls. A labelled block in the user turn is accepted by every model.
- **k6 or autocannon for the load test:** new dependencies; a 200-line script with the real app
  (`pnpm --filter api load-test`) is enough.

## Consequences

- Measured (`evals/reports/2026-12-17-b08-track-b.md`): 60/63 cases pass (B-07's 57: 54, B-07 itself 55);
  first activity p95 32 ms; first answer word p50 2.1 s (B-07 2.9 s), p95 6.2 s (B-07 6.5 s): **the 2.5 s
  p95 target is still missed**, because Sonnet thinks before its first word. Options are listed in the report;
  choosing one is the owner's call. Cost per answer $0.0023 (B-07 $0.0031).
- Load test (`evals/reports/2026-12-17-b08-load-test.md`): 15 minutes at 10 answers/s, ten shops, no budget
  overrun; the limited shops stopped at 97.9–99.9 % of their budget.
- Every question about the catalogue or shop rules now costs a search (one Voyage embedding and
  rerank, about $0.0003), also when the answer does not need it, and about 1–2K more uncached input
  tokens when results are passed on.
- A shop at the end of its budget cannot use its last cents (less than one $0.05 reservation).
- One platform Turnstile key: a free Cloudflare widget allows 10 hostnames, and an account 20
  widgets. Enough for the pilot; for more shops, per-shop widgets through Cloudflare's widget API
  (`/accounts/{id}/challenges/widgets`) or an Enterprise "any hostname" widget. To decide before
  more than about ten shops go live.
- The `budget_alerts` outbox must be sent before paying merchants (B-11/B-12).
