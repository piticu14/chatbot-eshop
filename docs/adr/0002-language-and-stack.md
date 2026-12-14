# 0002 Language and stack

- Status: Accepted
- Date: 2026-12-14
- Decisions: D-03 (guide v2 §2)
- Source: `brief/ChatBot-Language-and-Stack.md` §1, §4, §5 (researched 8 Dec 2026)

## Context

The product needs:
- an embeddable widget on foreign storefronts (R1);
- many concurrent streamed answers (R2);
- multi-tenancy (R3);
- e-shop connectors (R4);
- LLM orchestration with tools and prompt caching (R5);
- MCP and agentic-commerce protocols (R6);
- public-endpoint security (R7);
- a merchant dashboard (R8);
- per-tenant evaluation and observability (R9).

It is built mostly with Claude Code by one developer (R10). The existing Laravel app was deliberately
**not** counted as an advantage.

## Decision

**TypeScript everywhere:** Node.js (Active LTS) backend, Preact widget and React dashboard, in a pnpm +
Turborepo monorepo. Python only if a later ADR says so.

Answer from stack doc §1:

| | Choice | One-line reason |
|---|---|---|
| **Recommended** | **TypeScript** everywhere | The widget must be JavaScript anyway. One language then covers widget, API, streaming, MCP and e-shop apps. The TypeScript AI tooling is production-grade. |
| **Alternative** | **Python** backend (FastAPI + Pydantic AI) with a TypeScript widget and dashboard | Deepest AI/ML ecosystem, at the cost of two languages and two toolchains. |
| Laravel / PHP | **Not recommended** (scored last of six) | Weakest for long-lived streaming connections and the AI/MCP ecosystem. |

Scoring matrix from stack doc §4 (1 = poor, 5 = excellent, for **this product**):

| Criterion (weight) | TypeScript | Python | C#/.NET | Go | Java/Kotlin | PHP/Laravel |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| AI/LLM ecosystem and SDKs (20%) | 4 | **5** | 4 | 3 | 4 | 3 |
| Streaming and concurrency (15%) | **5** | 4 | **5** | **5** | 4 | 2 |
| Embeddable widget and shared front end (15%) | **5** | 2 | 2 | 2 | 2 | 2 |
| E-shop integrations (10%) | **5** | 3 | 2 | 2 | 2 | 4 |
| MCP and agent protocols (10%) | **5** | **5** | **5** | **5** | 4 | 3 |
| SaaS building blocks (10%) | 4 | 3 | 4 | 3 | 4 | **5** |
| Community and Claude Code effectiveness (10%) | **5** | **5** | 3 | 3 | 3 | 4 |
| Operations simplicity and cost (10%) | 4 | 4 | 3 | **5** | 3 | 4 |
| **Weighted total** | **4.60** | **3.90** | 3.55 | 3.45 | 3.30 | 3.20 |

Even with the widget weight set to 0, TypeScript and Python stay in the top two.

Main libraries (stack doc §5.2, exact versions pinned when each is added):
- **Services:** Hono (API), Zod 4 (contracts), AI SDK 7 + `@ai-sdk/anthropic`, `@anthropic-ai/sdk`
  (Batch API, citations), `@modelcontextprotocol/sdk` v2.
- **Data:** PostgreSQL 17+ with RLS, Drizzle ORM, Qdrant (dense + sparse), Voyage `voyage-4`,
  BullMQ + Redis.
- **Product features:** Better Auth, Stripe, Preact + Vite with Shadow DOM (widget), React + TanStack
  (dashboard).
- **Operations and tooling:** OpenTelemetry + Langfuse, Evalite or promptfoo, Vitest, Playwright, Biome.

S-01 tooling: Node.js **26** (Active LTS, pinned in `.nvmrc`), pnpm (pinned in `packageManager`),
TypeScript strict and Biome, all at exact versions.

## Alternatives considered

- **Python backend** (score 3.90). Strongest AI/ML ecosystem, but two languages and two CI pipelines
  with duplicated contract types. It would win only if local models or ML research became a core
  feature.
- **PHP/Laravel** (3.20). Best SaaS scaffolding, but PHP-FPM ties one worker to each open stream, and
  the MCP PHP SDK is Tier 3. Use it only for the WooCommerce/WordPress loader plugin.
- **C#/.NET** (3.55), **Go** (3.45) and **Java/Kotlin** (3.30): strong runtimes. They lose on the
  widget, on e-shop integrations and on weight for a solo developer.

## Consequences

- One toolchain; shared Zod types between widget, API and dashboard.
- Fast-moving AI libraries: exact version pins, planned upgrades, and a full evaluation run after every
  upgrade of AI SDK, MCP SDK, Qdrant or a platform API (guide §10.4).
- Fewer evaluation libraries than Python. We accept this and use a shared TypeScript scorer, with
  promptfoo or Evalite on top.
