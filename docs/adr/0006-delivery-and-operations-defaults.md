# 0006 Delivery and operations defaults

- Status: Accepted with assumptions
- Date: 2026-12-14
- Decisions: D-09, D-10, D-11, D-12, D-13, D-14 (guide v2 §2)

## Context

Guide v2 S-01 requires every decision in §2 to be recorded or marked `ASSUMPTION:`. ADRs 0001–0005 cover
D-01 to D-08. This ADR groups the remaining delivery and operations decisions, so each one has one place
to be updated when the owner decides.

## Decision

**D-09 Hosting (open).**
`ASSUMPTION:` guide defaults.
- **Track B pilot:** one EU VM (e.g. Hetzner, 16 GB) running Postgres, Redis, Qdrant, API and worker in
  Docker. The widget is served from a CDN. Langfuse Cloud Hobby for observability.
- **Track A:** ~~Dify Cloud~~ **Decided by the owner in A-01 (2026-12-14):** self-hosted Dify 1.21.0 in
  Docker on the owner's workstation, loopback only (ADR 0003, `prototype-dify/HOSTING.md`).
- No cloud resources are created without the owner's approval.

**D-10 Owner of answer quality (decided 2026-12-14).** The product owner (the repository owner). They
signed off the evaluation dataset in S-02, and they confirm the targets in guide §10.2 after the Track A
baseline.

**D-11 Pricing model for merchants (open, not blocking until B-14).**
`ASSUMPTION:` none chosen yet. The constraint is fixed: plan prices must cover the LLM cost per
conversation (at the Haiku/Sonnet mix) plus a hosting share and margin. Per-tenant budgets (B-08) are the
technical protection.

**D-12 Budget (open).**
`ASSUMPTION:` pilot cap of **$50/month** on the Claude API, with a spend alert at **$25**. Separate
Anthropic workspaces and keys per environment, and a separate one for Track A/Dify. The Start tier is
enough until real merchants arrive.
- **Track A (owner decision, A-02, 2026-12-14):** Anthropic workspace `chatbot-track-a` with a **$10/month**
  limit and an alert at $5. The organisation limit is also $10 (alert $5) and auto-reload is off, so the
  organisation limit must be raised before any Track B workspace is used. Voyage has no hard cap: a $1
  budget alert only.

**D-13 Platform order (decided).**
1. Generic: script tag + feed + crawler.
2. Order-lookup webhook (+ push API).
3. Shoptet.
4. Shopify.
5. WooCommerce.
6. Others on demand.

**D-14 Repository (decided default).** One git repository = the pnpm monorepo. Track A lives in
`prototype-dify/`.
- One step ID = one branch = one PR, named `feat/<step-id>-<short-name>`.
- Conventional Commits. Claude Code commits; the owner pushes and merges.
- Files in `brief/` are read-only. Guide v2 in `docs/` is updated in the same PR when reality differs,
  with a line in `docs/architecture/deviations.md`.

**Chat rate limits (B-03, owner decision, 2026-12-15).** Starting values per minute, changeable by environment
variable: 20 new sessions per IP; messages: 10 per visitor, 30 per IP, 300 per shop. A message has at most
1,000 characters. Without Redis the API refuses requests (503), because an unlimited public chat has
unlimited cost. Review with real traffic in B-13.

## Alternatives considered

- **Managed services from day one (managed Postgres, Qdrant Cloud, Kubernetes).** Rejected for the pilot:
  roughly €400–900/month (guide §9.4) before any merchant pays. Revisit at tens of merchants.
- **A separate repository for the Dify prototype.** Rejected: Track A reuses `packages/contracts`,
  `packages/connectors` and `evals/`.
- **Deciding a pricing model now.** Rejected: no measured cost per conversation yet (A-06, B-13).

## Consequences

- Hosting, budget and quality-owner assumptions must be confirmed before A-01 (Dify, spend limit) and
  before B-13 (pilot).
- When the owner decides any of these, update this ADR: remove `ASSUMPTION:` and add the date.
