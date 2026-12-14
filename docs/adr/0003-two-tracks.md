# 0003 Two tracks: Dify prototype (A) and TypeScript product (B)

- Status: Accepted (D-06 is an assumption)
- Date: 2026-12-14
- Decisions: D-04, D-06 (guide v2 §2, §3)

## Context

The original plan compared two approaches: A = configure a ready platform (Dify), B = build our own. Both
now serve shoppers, but Dify's licence does not allow operating it as a multi-tenant service without a
commercial licence from LangGenius (tenant = workspace). We still want fast, measured answers on:
- answer quality on a real catalogue;
- token use per answer;
- Haiku vs Sonnet;
- the effort of "configure" vs "build".

## Decision

| | **Track A – Dify prototype** | **Track B – TypeScript product** |
|---|---|---|
| Purpose | Learn fast: quality, token profile, Haiku vs Sonnet, typical shopper questions | The product we sell |
| Tenants | **Exactly one** (our demo shop). Never a second merchant. | Many |
| Location | `prototype-dify/` | `apps/`, `packages/` |
| Orders, cart | No. The bot says "contact the shop". | Yes (B-10, cart event) |
| Effort | 3–5 working days | MVP 6–8 weeks |
| What survives | Evaluation dataset, feed parser, canonical models, prompt rules, measured numbers | Everything |
| End | Report `evals/reports/<date>-track-a.md`, then switch off | Production |

- **Order of work:** Phase S, then Track A, then Track B. Track A **should** finish before B-07 so its
  measurements feed the agent design. B-01 to B-04 may run in parallel after S-01.
- **Only Track B** is ever offered to merchants.
- **Licence note (D-04, A-01):** Dify is used for one own demo shop only. Running it for several merchants
  needs a commercial licence, so Track A must never grow into the product. The Dify embed token is public,
  so the Anthropic workspace used by Dify gets a low spend limit (ADR 0006).

**D-06 Demo shop (open).**
`ASSUMPTION:` our own demo shop with a public product feed. If none exists: a synthetic Czech catalogue
(200–1,000 products in Heureka XML format, with sizes, colours, prices and stock), plus 10–20 policy pages
on a static demo site. Includes one deliberately poisoned product description (S-02). Owner to confirm in
S-02.

**A-01 hosting (owner decision, 2026-12-14).**
Track A runs **self-hosted Dify 1.21.0 in Docker on the owner's workstation**, published on `127.0.0.1` only,
with every default secret replaced by a fresh value. Runbook, pinned image digests and switch-off commands:
`prototype-dify/HOSTING.md`. The data is public catalogue data from one demo shop, so a local instance is
enough. It avoids a Dify Cloud account and its document and rate limits, and costs nothing. The licence note
above still applies: one own demo shop, never a second merchant.

## Alternatives considered

- **Only Track B.** Rejected: no early real-world numbers. The §9 cost model would stay an assumption
  until week 5.
- **Dify as the product.** Rejected: licence (multi-tenant clause), and no control over tenant isolation,
  widget or billing.
- **Self-hosted Dify from the start.** Rejected as the S-01 default: slower to set up. Dify Cloud is fine
  because Track A uses only public catalogue data. Self-hosting stays the fallback (D-09).
  *Superseded in A-01:* the owner chose a local self-hosted instance (see "A-01 hosting").
- **Dify Cloud (A-01).** Not chosen: needs an account and a paid plan for the document limit (500 on
  Professional), plus a shared 300 RPM per workspace.
- **Self-hosted on a 16 GB cloud VM (A-01).** Not chosen: a cloud resource with TLS and an IP allowlist to
  manage for a few days of prototyping. It remains the option if A-05 needs a public URL.

## Consequences

- Shared artifacts (`packages/contracts`, `packages/connectors/feed`, `evals/`) must be usable by both
  tracks. They are built in Phase S.
- The A-06 report replaces the assumed tokens per answer (guide §9.2) and sets the model-routing
  thresholds for B-07.
- The Dify workspace is switched off (or scheduled to be) when A-06 is done.
