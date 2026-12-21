# 0012 Observability: logs, traces, metrics and alerts

- Status: Accepted with assumptions
- Date: 2026-12-21
- Decisions: guide v2 §6 B-11; data-protection.md §6.3–6.4; owner approval of the B-11 plan on
  2026-12-21 (new packages, the Grafana service and the read-only metrics role)

## Context

B-11 asks for structured logs with a request ID, OpenTelemetry traces (retrieval, LLM, tools) to Langfuse,
prompt bodies redacted unless sampled, and per-tenant metrics (answers, cost, TTFT p50/p95, error rate,
cache hit rate, budget usage). It is done when a dashboard shows these and alerts fire on an error rate
over 5 %, p95 TTFT over 4 s, or a tenant at 80 % of its budget.

What already existed: `console` lines, `logError()` (error types only), `redact()` (B-08), and every
number the metrics need in Postgres: `messages` (status, `ttft_ms`, latency, error code), `usage_daily`
(answers, tokens, cost) and `budget_alerts` (the API's 80 % and 100 % records). The live Langfuse docs
(2026-12-21) showed that the free Hobby plan has 2 alerts, no error-rate alert, and no view of our
budgets, and that `@langfuse/otel` 6.2.0 needs OpenTelemetry exporter packages below 0.300.

## Decision

1. **One package, `@eshop-chat/observability`,** used by api, worker, agent and retrieval:
   - `log`: one JSON object per line (`time`, `level`, `service`, `msg`, the request context, fields).
     Every string, nested ones too, goes through `redact()` and is cut at 500 characters. Errors are
     logged by type and code only (`errorChain()`), as before. `LOG_LEVEL` (default `info`).
   - **Request ID:** Hono's `requestId` middleware. A short ID (at most 64 word characters) from a proxy
     is kept, anything else is replaced by a UUID. It is returned in `x-request-id` (also exposed to the
     widget through CORS). An `AsyncLocalStorage` context puts it, the tenant and the site on every line
     the request logs. Each request gets one `request` line with method, path, status and duration.
     Worker jobs carry `jobId` and the tenant the same way.
   - **Traces:** plain `@opentelemetry/api` spans with Langfuse's attribute names, so the libraries do
     not depend on the Langfuse SDK and stay no-ops without a tracer provider (tests, CI, no keys).
     `startTracing()` (only in `apps/api/src/main.ts`) registers a `NodeTracerProvider` with
     `LangfuseSpanProcessor`. Only our tracer's spans are exported (`shouldExportSpan`), its `mask`
     redacts again, and media upload is off.
2. **One trace per answer** (`chat.answer`), started after the rate limits and the global cost check, so
   refused floods leave no trace:
   - children: `search` (retriever: type, result count, reranked) for the prefetch and every search tool;
     `claude.messages` (generation) per model request with the model, usage in separate buckets (input,
     cache read, cache write, output), cost and the first token time; `tool.<name>` per tool call with
     status and duration;
   - every span carries the tenant, site and request ID as trace metadata and the tag `tenant:<id>`, and
     the conversation ID as session ID once it exists (copied by `TraceScopeProcessor` at span start,
     because Langfuse filters on attributes present on every span);
   - the root gets status, latency, TTFT, first activity, model, cost, tool calls and products when the
     answer is stored; a failed answer is `ERROR`, an answer refused before it started (budget, inactive
     shop) is `WARNING` with the error code;
   - never a visitor ID or customer ID.
3. **Bodies only in sampled traces:** `TRACE_BODY_SAMPLE_RATE` (`ASSUMPTION:` 0.1) decides per answer
   whether the root carries the shopper's question and the answer text, tools their (already redacted)
   arguments and searches their query and result keys, all redacted. Generations never carry prompts or
   output, and tool results (shop data, order status) are never traced. Tokens, cost, latency and statuses
   are on every trace.
4. **Metrics from Postgres, not from Langfuse.** Postgres has every answer, while Langfuse would only
   have what was traced and would cost units for it. The operator dashboard is **Grafana 13.4.0** in
   `infra/docker-compose.yml` (profile `ops`, loopback port 13000, usage reporting and update checks off),
   provisioned from files in `infra/grafana/`: the data source, the dashboard "E-shop chat: operations"
   and three alert rules. `pnpm ops` creates the metrics user and starts it.
5. **A read-only path for Grafana that does not weaken tenant isolation:**
   - `chat_metrics_owner` (no login, no members) owns three views and has a `metrics_read` policy
     (`FOR SELECT USING (true)`) on `messages`, `usage_daily`, `tenants` and `budget_alerts`, plus column
     grants on number, status and time columns only. It cannot read message text, sources, diagnostics,
     feedback, customer references or any other table.
   - Views: `metrics_answers` (finished assistant answers: tenant, time, status, model, TTFT, latency,
     error code), `metrics_usage_daily`, `metrics_budget` (this UTC month's spend and the highest alert
     level the API recorded, per tenant).
   - `chat_metrics` may select from the three views and nothing else. The Grafana login user
     (`METRICS_DATABASE_URL`, created by `migrate` when set) is a member of `chat_metrics` only.
   - The app user cannot read the views, and the metrics user cannot become the views' owner.
6. **Alerts** (Grafana file provisioning, evaluated every minute, one alert instance per tenant):
   - error rate (failed / complete + failed) over 5 % in the last 15 minutes, held 5 minutes;
   - p95 TTFT over 4 s in the last 15 minutes, held 5 minutes;
   - a tenant at 80 % of its budget: fires when `budget_alerts` has this month's 80 % or 100 % record.
     The API writes that record against the budget it actually enforces (the tenant's own or
     `DEFAULT_TENANT_MONTHLY_BUDGET_USD`), so Grafana does not need to know the default.
   - `ASSUMPTION:` the two rate alerts need at least 10 answers in the window, so one failure in a quiet
     shop does not page anyone.
   - Notifications go to Slack through an incoming webhook (`ALERT_WEBHOOK_URL`, Grafana's `slack`
     contact point: Slack rejects the generic webhook's JSON), grouped by alert and tenant, repeated every
     4 hours while firing, with a message when resolved.

## Alternatives considered

- **Everything in Langfuse (dashboards and alerts).** Rejected: 2 alerts on Hobby (Core: $29 a month for
  20), no error-rate measure (only a workaround with scores), no budgets, and incomplete numbers whenever
  traces are sampled or dropped. Langfuse stays the place for single-answer debugging and model cost.
- **An operator page in the API and an alert checker in the worker.** Rejected: more of our own code for
  what Grafana provides (charts, multi-tenant alert instances, notification routing, silences).
- **Prometheus metrics (`/metrics`) with Grafana.** Rejected for now: a second store for numbers Postgres
  already holds, and per-tenant labels would need care. Revisit when request-level metrics that Postgres
  does not have (e.g. HTTP latency by route) are needed.
- **A Grafana user with `BYPASSRLS`, or membership in `chat_app`.** Rejected: both would expose message
  text and every table. The views plus column grants expose only aggregates' inputs.
- **pino for logs.** Rejected: our needs are a JSON line, a context and `redact()` (about 100 lines).
- **`@langfuse/tracing` in the libraries.** Rejected: plain OpenTelemetry spans keep agent and retrieval
  free of the Langfuse SDK; only the api's entry point knows where spans go.
- **Self-hosted Langfuse.** Rejected for the pilot: ClickHouse, Redis, S3 and more containers on a 16 GB
  VM. The EU cloud region is in data-protection.md already.

## Consequences

- New dependencies (exact versions): `@opentelemetry/api` 1.9.1 (the 2.12 SDK packages require
  `< 1.10`), `@opentelemetry/core`, `sdk-trace-base`, `sdk-trace-node` 2.12.2,
  `@opentelemetry/exporter-trace-otlp-http` and `otlp-exporter-base` 0.223.3 (the newest below 0.300,
  Langfuse's peer range), `@langfuse/otel` 6.2.0. New image `grafana/grafana:13.4.0`.
- Langfuse needs an account (EU region, Hobby) created by the owner, and `LANGFUSE_PUBLIC_KEY` /
  `LANGFUSE_SECRET_KEY` in `.env`. Until then nothing leaves the machine and everything is tested with
  in-memory exporters. One answer is about 4–8 Langfuse units (trace, search, 1–3 generations, tools), so
  Hobby's 50,000 units cover roughly 7,000 answers a month.
- `LANGFUSE_HOST` became `LANGFUSE_BASE_URL` (the SDK's name), default `https://cloud.langfuse.com`.
  The worker does not trace yet (no model calls there); it logs JSON.
- A shop without its own budget is shown with the dashboard constant `default_budget_usd` (10), which must
  be changed with `DEFAULT_TENANT_MONTHLY_BUDGET_USD`. The budget alert itself does not depend on it.
- Production: give Grafana a real admin password (`GRAFANA_ADMIN_PASSWORD`), keep its port off the public
  internet (SSH tunnel or a VPN), and use `sslmode` per the database's setup.
- `db` CLIs and the database pool's idle-error line still use `console` (redacted); they are not request
  paths.
