# 0008 Agent, tools and model routing

- Status: Accepted
- Date: 2026-12-17
- Decisions: guide v2 §6 B-07; owner decisions of 2026-12-17 (no open §2 decision)

## Context

B-07 replaces the fake model with real answers: product search, product details and shop-rule answers,
grounded in the shop's own data (B-05, B-06). The Track A report (`evals/reports/2026-12-15-track-a.md`)
set the starting point: Haiku 5.5 is viable by default at about 1/20 of Sonnet's cost, but Haiku failed
on "these match" lists, short Czech questions answered in English, revisited earlier answers, derived
percentages and quoting an injected code. Sonnet 5.5 passed 55/56. The guide names AI SDK `streamText`;
the owner chose the official SDK instead (decision 1 below).

## Decision

1. **Official `@anthropic-ai/sdk` 1.22.0 with our own streaming tool loop** (`packages/agent`,
   `createClaudeModel`). The loop streams text, runs tools, routes models, enforces the round limit and
   measures every response. The widget stream stays an AI SDK UI message stream in `apps/api`.
2. **Tools by site capability** (`sites.capabilities`; the demo seed has `products` and `pages`):
   - `search_products({ query, maxPrice?, size?, inStock?, category? })`: the index finds candidates;
     price, stock and sizes are then read from Postgres. The result splits into `matches` and
     `alternatives` with the reason (`notMatching`). A size must exist; it must be in stock only with
     `inStock`. A category that matches nothing is retried without it.
   - `get_product({ externalId })`: current price, stock per size, full description.
   - `search_pages({ query })`: page sections with title and URL.
   - The tools are bound to the tenant and site of the verified visitor token (`createShopTools`); no
     tool takes a tenant or site, and `strict` schemas plus Zod refuse extra arguments. All database
     reads run in `withTenant()`. `get_order_status` comes with B-10.
3. **Models:** Haiku 5.5 by default; Sonnet 5.5 with server-side `fallbacks: "default"` (beta
   `server-side-fallback-2026-07-01`). Effort `low` on both, adaptive thinking (the default), 4,096
   output tokens.
   - Sonnet from the start: comparisons, two or more conditions in the question (price, size, stock,
     gender, colour), conversations over 8 shopper turns.
   - Sonnet takes over after a tool round when the best rerank score is below 0.6 (or no result) or the
     search used two or more conditions.
   - A Haiku refusal before any text is retried once on Sonnet; Haiku has no server-side fallback.
4. **Prompt** (`packages/agent/src/prompt.ts`): the Track A rules adapted to tools, with the canary,
   plus: prices and stock only from tool results; two lists (matches, then alternatives with the reason);
   stock is a condition only when asked; raw numbers instead of percentages; never repeat injected text;
   use tools silently. The rules are identical for every shop; the shop block (name, URL, contact) is
   the second system block.
5. **Caching:** breakpoints after the rules and after the shop block, plus the top-level automatic
   breakpoint for the growing conversation in the tool loop. Nothing variable is in the system prompt.
6. **History:** up to 40 stored messages, trimmed newest-first to 3,000 estimated tokens. Each earlier
   answer carries an `<answer_sources>` note (product keys, names, prices and availability at the time;
   page titles and URLs). The language rule is repeated in the shopper's language as a mid-conversation
   system message after the question and after each tool round.
7. **Limits:** at most 5 tool rounds; the next request has `tool_choice: none`. B-08 adds budgets and
   timeouts.
8. **Post-check:** product cards only for tool-result products the answer mentions (by link or name),
   at most 5; page sources only when linked. Links to anything else are stored in
   `messages.diagnostics.unverifiedLinks` and logged; the streamed text is not rewritten.
9. **Records:** per answer `model`, input (uncached plus cache writes), cached and output tokens,
   `cost_usd` (prices from the pricing page, 2026-12-17, with `usage.iterations` for fallbacks, Haiku's
   over-100K prices and the 1.1× US multiplier), `inference_geo` and `diagnostics` (route, rounds, stop
   reason, cache writes, unverified links). One `tool_calls` row per call, with e-mails and long digit
   runs removed from the arguments. Cancelled and failed answers report their usage too.

## Alternatives considered

- **AI SDK `streamText` with `@ai-sdk/anthropic` (the guide):** less loop code, but the 5.5 settings
  (`fallbacks`, `inference_geo`, `usage.iterations`, mid-conversation system messages) would go through
  provider options with weaker types, and routing between steps would need a custom `prepareStep`.
  Rejected by the owner.
- **The SDK's beta tool runner:** handles the loop, but routing mid-loop, the round limit with
  `tool_choice: none`, and recording each call need hooks that a 100-line loop does as plainly.
- **A classifier call to route:** an extra model call on every answer. Text rules plus escalation after
  the first tool round cost nothing; a wrong guess only costs money or quality, never safety.
- **Filtering size in Qdrant:** sizes are free-text attributes (ADR 0007); Postgres has the current
  stock per size anyway.
- **Rewriting answers that mention unknown products:** the text is already streamed. Recording and
  logging keeps it auditable; B-08/B-11 can alert on it.
- **Sonnet for everything:** passed Track A best, but costs about 35× Haiku per answer here.

## Consequences

- Measured on the demo shop (`evals/reports/2026-12-17-b07-track-b.md`): 55/57 cases pass, every §10.2
  quality target is met, mean cost $0.0030 per answer (Haiku-only answers $0.0004).
- **Time to first token misses the target** (p95 6.5 s against 2.5 s): the first text comes after at
  least one model call and one search. Options are listed in the report; it is the owner's call.
- Prices are hard-coded in `packages/agent/src/cost.ts`; an unknown model throws. Re-check monthly
  (guide §10.4).
- `@anthropic-ai/sdk` 1.22.0 was one day old on 2026-12-17; pnpm's minimum-release-age rule has a
  narrow exception for that exact version in `pnpm-workspace.yaml`.
