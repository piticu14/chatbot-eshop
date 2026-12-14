# E-shop AI Chatbot (standalone SaaS) – Language and Library Choice

| | |
|---|---|
| **Status** | Research result and recommendation, ready for a decision |
| **Researched on** | 8 Dec 2026 |
| **Related documents** | `ChatBot.md` (original draft, unchanged) and `ChatBot-Implementation-Guide.md` (review, costs, step-by-step plan) |
| **New requirement** | The chatbot is a **standalone product** that many different e-shops can add to their storefronts. It is not tied to Laravel or PHP. |
| **Audience** | People deciding the stack, and Claude Code (§9 has instructions) |

> **How to read this document**
> - §1 gives the answer. §2–§4 show how it was reached. §5 and §6 are the two stacks (recommended and alternative), with concrete libraries. §7 explains why the other languages were not chosen. §8 lists what changes in the implementation guide.
> - The current Laravel app was deliberately **not** counted as an advantage. Every language was scored only on how well it fits this product.

---

## 1. Answer

| | Choice | One-line reason |
|---|---|---|
| **Recommended** | **TypeScript** everywhere: Node.js backend, embeddable widget, merchant dashboard | The widget must be JavaScript anyway. One language then covers widget, API, streaming, MCP and e-shop apps (Shopify's own AI-chat template is TypeScript). The TypeScript AI tooling is now production-grade. |
| **Alternative** | **Python** backend (FastAPI + Pydantic AI) with a TypeScript widget and dashboard | The deepest AI/ML ecosystem (evaluation, local models, retrieval research). The cost is two languages and two toolchains. |
| Laravel / PHP | **Not recommended** for this product (scored last of six) | Excellent for SaaS scaffolding, but weakest for long-lived streaming connections and the AI/MCP ecosystem. The widget would still need a separate JavaScript project. |

**Important consequence for the earlier guide:** Variant A (Dify) is **not suitable** for a product sold to many e-shops. Dify's licence does not allow operating it as a multi-tenant service without written permission from LangGenius (a commercial licence). The rest of the guide (RAG design, security rules, evaluation, cost model) still applies. §8 maps the changes.

---

## 2. What the product requires (the criteria behind the choice)

A chatbot sold to many e-shops is a different product from an internal assistant:

| # | Requirement | Why it matters for the language |
|---|---|---|
| R1 | **Embeddable widget** loaded through one `<script>` tag on foreign storefronts (Shopify, Shoptet, WooCommerce, custom) | Must be JavaScript/TypeScript. Must be small and isolated from the host CSS (Shadow DOM). |
| R2 | **Many simultaneous streamed answers** (shoppers on hundreds of shops at once) | The runtime must handle thousands of open SSE connections cheaply (async I/O). |
| R3 | **Multi-tenancy**: each e-shop is a tenant with its own catalogue, settings, limits and billing | Strong typing, a good ORM or migrations, row-level isolation |
| R4 | **E-shop connectors**: product feeds, platform APIs (Shoptet, Shopify, WooCommerce, PrestaShop), order status, cart actions | Platform SDKs, app templates, webhooks |
| R5 | **LLM orchestration**: tool calling, RAG, citations, prompt caching, model routing (Haiku/Sonnet) | Quality of the Anthropic SDK and the agent frameworks |
| R6 | **MCP and agentic-commerce protocols** (MCP 2026-07-28, Shopify/Google UCP) | A Tier 1 MCP SDK and ecosystem momentum |
| R7 | **Public endpoint security**: abuse, cost attacks, prompt injection from shoppers and from product data | Mature middleware, rate limiting, bot protection |
| R8 | **Merchant dashboard**: onboarding, settings, conversation history, analytics, billing | Shared types with the API |
| R9 | **Evaluation and observability** per tenant | Evaluation frameworks, OpenTelemetry |
| R10 | **Built mostly with Claude Code** by one developer | Typed languages and popular stacks give AI coding agents the best results |

---

## 3. Research findings per language (December 2026)

### TypeScript / Node.js
- **Adoption:** TypeScript became the most-used language on GitHub in August 2025, and Octoverse 2026 again ranks it ahead of Python and JavaScript. GitHub links the shift partly to AI-assisted coding, where types make generated code easier to verify.
- **AI SDK (Vercel) 7:** over 16 million weekly downloads. Version 7 (June 2026) targets production agents with durable `WorkflowAgent`, tool approvals and stable telemetry. Version 7.1 shipped on 3 Dec 2026. The release cadence is fixed (monthly minors, one major per year, 18 months of backported support). Some features (for example durable `WorkflowAgent`) are tied to Vercel's platform. The core (`streamText`, tools, UI message stream) is not.
- **Mastra 1.x:** a TypeScript agent framework (agents, memory, workflows, RAG, evaluations, MCP, a local Studio), Apache 2.0, stable since January 2026.
- **MCP:** the TypeScript SDK is Tier 1 and v2 implements spec 2026-07-28.
- **Anthropic:** an official TypeScript SDK (`@anthropic-ai/sdk`). Anthropic also acquired the Bun runtime (Dec 2025) and keeps it open source.
- **E-commerce:** Shopify's official AI-shopping template (`shop-chat-agent`) is a React Router (TypeScript) backend that talks to Claude and acts as an MCP client, plus a theme-extension chat UI. Shopify has since moved storefront agent access towards UCP endpoints and Shop MCP.
- **Weak spots:** fewer ML and evaluation libraries than Python. Several AI libraries move quickly, so versions must be pinned and upgrades planned.

### Python
- The strongest AI/ML ecosystem: nearly half of new AI repositories on GitHub are Python. Pydantic AI (2.x, type-safe agents), LangGraph 1.x (graph workflows, stable API), Ragas and DeepEval (evaluation), local-model tooling.
- MCP SDK: Tier 1 (v2). Anthropic SDK: official.
- **Weak spots for this product:** the widget and dashboard still need TypeScript, so it is two languages. Higher memory per concurrent connection than Node.js, although FastAPI/async handles streaming well. Fewer e-commerce platform SDKs and templates.

### PHP / Laravel
- The ecosystem has matured: `laravel/ai` became stable with Laravel 13 (March 2026). Neuron AI, Prism and Symfony AI also exist. `laravel/mcp` provides MCP servers with Sanctum/OAuth.
- The official MCP **PHP SDK is Tier 3**. Long-running streamed responses occupy PHP-FPM workers. Octane or FrankenPHP help, but they change the runtime model.
- Strong SaaS building blocks (Cashier billing, queues, Filament admin) and an official Shoptet PHP SDK.
- The widget still needs a separate JavaScript project.

### C# / .NET, Go, Java / Kotlin
- **.NET:** Microsoft Agent Framework 1.0 (April 2026, successor to Semantic Kernel and AutoGen). The C# MCP SDK is Tier 1. The Anthropic C# SDK is official. Excellent performance. Fewer e-commerce integrations in the Czech market. The widget is still separate.
- **Go:** the MCP SDK is Tier 1, the Anthropic Go SDK is official, and it has top concurrency and operational simplicity. The agent/RAG ecosystem is thinner, so more is written by hand.
- **Java/Kotlin:** Spring AI 2.0 GA (June 2026). The Java MCP SDK is **Tier 2**. Heavy for a one-person SaaS.

### Official SDK support (the hard facts)

| Language | Anthropic SDK | MCP SDK tier | Main agent / LLM framework (stable) |
|---|---|---|---|
| TypeScript | ✅ official | **Tier 1** | AI SDK 7, Mastra 1.x, LangGraph.js |
| Python | ✅ official | **Tier 1** | Pydantic AI 2.x, LangGraph 1.x, MS Agent Framework 1.0 |
| C# | ✅ official | **Tier 1** | MS Agent Framework 1.0 |
| Go | ✅ official | **Tier 1** | (thin; mostly own code) |
| Java | ✅ official | Tier 2 | Spring AI 2.0, LangChain4j |
| PHP | ✅ official | Tier 3 | laravel/ai, Neuron AI, Prism, Symfony AI |

---

## 4. Scoring matrix

Scores run from 1 (poor) to 5 (excellent) for **this product**. Weights reflect R1–R10.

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

How sensitive is this? Even if you set the widget weight to 0 (and assume a separate JavaScript widget for every option), TypeScript and Python stay in the top two, a few tenths apart. Python would win only if local models or ML research became a core feature.

---

## 5. Recommended stack: TypeScript

### 5.1 Architecture

```mermaid
flowchart LR
    subgraph Storefront["Merchant storefront (any platform)"]
      W["Widget<br/>Preact + Shadow DOM<br/>&lt;script&gt; tag"]
    end
    W -->|"SSE, visitor JWT"| API["API service<br/>Hono on Node.js LTS"]
    D["Merchant dashboard<br/>React + TanStack / Next.js"] --> API
    API --> AG["Agent core<br/>AI SDK 7 + Anthropic"]
    AG --> C["Claude Haiku 5.5 / Sonnet 5.5"]
    AG --> R["Retriever"]
    R --> Q[("Qdrant<br/>tenant-partitioned,<br/>dense + sparse")]
    AG --> T["Tools: product search, stock,<br/>order status, cart"]
    T --> CN["Connectors<br/>Shoptet · Shopify UCP · WooCommerce ·<br/>PrestaShop · XML feeds"]
    API --> PG[("PostgreSQL<br/>tenants, conversations, billing,<br/>RLS by tenant_id")]
    API --> RD[("Redis<br/>rate limits, queues")]
    WK["Worker<br/>BullMQ"] --> CN
    WK --> Q
    API -.-> OBS["OpenTelemetry → Langfuse"]
```

### 5.2 Libraries

| Area | Library (pin exact versions) | Why this one | Fallback if it disappoints |
|---|---|---|---|
| Runtime | **Node.js (current Active LTS)**, pnpm | Most compatible production runtime | Bun (fast tooling, Anthropic-owned, open source) |
| Monorepo | **pnpm workspaces + Turborepo** | Shared types between widget, API, dashboard | Nx |
| HTTP API | **Hono** | Web-standard `Request`/`Response`, first-class streaming, small, runs on Node, Bun and edge runtimes | Fastify. NestJS if the team grows and wants strict structure. |
| Validation and contracts | **Zod 4** (+ `@hono/zod-openapi`) | One schema → runtime validation, types, OpenAPI | Valibot |
| LLM, tools, streaming | **AI SDK 7** (`ai`, `@ai-sdk/anthropic`) | De-facto TypeScript standard; UI message stream protocol used by the widget; provider-agnostic | `@anthropic-ai/sdk` directly |
| Claude-specific features | **`@anthropic-ai/sdk`** | Batch API, citations and anything AI SDK does not cover yet | – |
| Agent framework (optional) | **Mastra 1.x** | Memory, workflows, evaluations and Studio in one package, built on AI SDK | Plain AI SDK `ToolLoopAgent` (default for the MVP) |
| MCP | **`@modelcontextprotocol/sdk` v2** | Tier 1, spec 2026-07-28; client for platform MCP servers (Shopify), server to expose your tools | – |
| Relational DB | **PostgreSQL 17+** with row-level security on `tenant_id` | Tenants, conversations, billing; RLS makes tenant leaks a database error, not a code bug | – |
| ORM and migrations | **Drizzle ORM + drizzle-kit** | Type-safe SQL, light, supports RLS policies | Prisma |
| Vector search | **Qdrant** (`@qdrant/js-client-rest`) with `tenant_id` as a tenant-partitioned payload index; dense + sparse hybrid | Filters applied inside the vector search; native multi-tenancy; hybrid search for SKU and brand matching | pgvector in the same Postgres (fine below a few million vectors) |
| Embeddings | **Voyage `voyage-4`** (multilingual) through the AI SDK provider or HTTP | Good Czech and English quality, cheap | OpenAI `text-embedding-3-small`; self-hosted BGE-M3 (TEI) |
| Background jobs | **BullMQ + Redis** | Catalogue sync, re-indexing, webhooks, retries, rate-limited API calls to platforms | pg-boss (Postgres only), Trigger.dev |
| Auth (dashboard) | **Better Auth** (or an external IdP) | TypeScript-native, organisations/teams | Auth.js, Clerk, Keycloak |
| Billing | **Stripe** (usage-based metering per tenant) | Charge per conversation or per token bundle | Paddle, Lemon Squeezy |
| Widget UI | **Preact + Vite library build (IIFE/ESM), Shadow DOM** | Small bundle (aim < 50 KB gz), style isolation; px units, not rem | Lit web components; iframe for maximum isolation |
| Dashboard UI | **React + TanStack Router/Query + shadcn/ui** (or Next.js) | Same language and types as the API | Vue/Nuxt |
| Rate limiting and abuse | `hono-rate-limiter` + Redis, **Cloudflare Turnstile**, per-tenant token budgets | Public widget = public cost surface | – |
| Observability | **OpenTelemetry + Langfuse** (self-host or cloud) | Traces per tenant/conversation, cost tracking | Helicone, Braintrust |
| Evaluation | **Evalite** or **promptfoo** + a JSONL dataset per tenant type | Runs in CI, compares models and prompts | Langfuse datasets |
| Tests | **Vitest**, **Playwright** (widget on real host pages: a Shopify Dawn theme, a Shoptet template, WooCommerce Storefront) | – | – |
| Lint and format | **Biome** (or ESLint + Prettier), `tsc --noEmit` in CI | – | – |

### 5.3 Repository layout

```text
eshop-chatbot/
  apps/
    api/          # Hono: public chat API (SSE), merchant API, webhooks
    worker/       # BullMQ workers: catalogue sync, indexing, usage aggregation
    widget/       # Preact widget → dist/widget.js (CDN)
    dashboard/    # Merchant admin
  packages/
    agent/        # prompts, tools, model routing, guardrails (AI SDK)
    retrieval/    # chunking, embeddings, Qdrant queries with mandatory tenant filter
    connectors/   # shoptet/, shopify/ (UCP, Admin API), woocommerce/, prestashop/, feeds/ (Heureka, Google Merchant XML)
    db/           # Drizzle schema, migrations, RLS policies
    contracts/    # Zod schemas shared by api, widget, dashboard
    evals/        # datasets, runners, metrics
  infra/          # docker-compose (postgres, redis, qdrant, langfuse), deployment
  docs/adr/
```

### 5.4 Design rules specific to a multi-tenant e-shop chatbot
1. **Tenant isolation everywhere:** every table has `tenant_id` with RLS. Every Qdrant query is built by a function that **requires** a `tenantId`. Tests try cross-tenant reads.
2. **Public widget security:** a publishable `site_key` plus an allowlist of storefront origins (check `Origin`). The API issues a **short-lived visitor JWT**. There are rate limits per IP, visitor and tenant, Turnstile on suspicious traffic, and a **hard monthly token budget per tenant**.
3. **Customer identity for order questions:** the e-shop signs the logged-in customer ID with a tenant secret (HMAC) in the widget's init call. Without that, order lookups require order number + e-mail verification. Never reveal order data based on the order number alone.
4. **Data sources per shop:** (a) product feed (most Czech shops already publish Heureka/Zboží or Google Merchant XML feeds, which makes a universal first connector); (b) platform API (Shoptet addon, Shopify app, WooCommerce REST API); (c) crawled policy pages (shipping, returns, FAQ).
5. **Live data through tools, not RAG:** price and stock come from the catalogue store refreshed by webhooks or sync, and order status from the platform API at question time.
6. **Product text is untrusted:** product descriptions and reviews can contain prompt injection. Keep them as data in the prompt and never give tools write access without explicit shopper confirmation (for example "add to cart" needs a click).
7. **Model routing for margin:** Haiku 5.5 by default for product Q&A (about $0.0008 per answer at the profile in the implementation guide). Escalate to Sonnet 5.5 for complex or low-confidence cases. Measure both on the evaluation set first.
8. **Per-tenant configuration:** tone, language, allowed topics, handover to a human (e-mail, or a helpdesk such as Smartsupp or Zendesk), opening hours.

### 5.5 Platform integration notes

> The chatbot core does not depend on any e-shop platform. **Any website** can use it, including a custom-built e-shop or an ordinary company site, through the script tag and the generic data options in §5.6. The platforms below are optional **connectors** that make installation and data sync automatic for shops on those systems.

| Platform | How the chatbot gets in | Data access |
|---|---|---|
| **Custom website / custom e-shop** | Script tag, npm package, or iframe (§5.6.1) | Feed, push API, crawler, and an optional "order lookup" webhook implemented by the website (§5.6.2) |
| **Shoptet** (dominant in CZ/SK) | Shoptet addon (marketplace). Settings page embedded in the Shoptet admin via iframe. Script injected into the storefront. | Shoptet REST API with a per-shop token issued at install. Permissions are declared and approved. The addon must run on your own infrastructure. |
| **Shopify** | Shopify app + theme app extension (chat bubble) | UCP / Shop MCP for agentic storefront actions, Admin/Storefront APIs, webhooks |
| **WooCommerce** | A small WordPress plugin (PHP, only a loader + settings) that injects the script | WooCommerce REST API with API keys created by the plugin |
| **PrestaShop / Upgates / custom** | Script tag + product XML feed | Feed + optional API, as available |

### 5.6 Integration model: platform-agnostic core with adapters

**Principle:** the agent, retrieval, widget and API know nothing about Shoptet, Shopify or any other platform. They work only with the product's **own data model** (products, pages, policies, orders) and with **capabilities** (for example "can look up orders"). Every platform, custom website included, is an **adapter** that translates its world into this model. A new platform therefore means a new adapter. The core does not change.

```mermaid
flowchart LR
    subgraph Core["Platform-agnostic core"]
      A[Agent + tools] --> M[(Canonical data:<br/>products, pages, policies)]
      A --> CAP{{Capabilities:<br/>catalog · orders · cart · customer}}
    end
    CAP --> GEN[Generic adapters<br/>feed · push API · crawler · webhooks]
    CAP --> PLAT[Platform adapters<br/>Shoptet · Shopify · WooCommerce · …]
    GEN --> CUSTOM[Any custom website]
    PLAT --> SHOPS[Platform e-shops]
```

#### 5.6.1 How the widget gets onto a website (all options, no platform needed)

| Option | For whom | Example |
|---|---|---|
| **Script tag** (default) | Any website: paste before `</body>` | `<script src="https://cdn.<product>/widget.js" data-site-key="pk_live_…" async></script>` |
| **JavaScript API** | Sites that want control (open the chat, pass the language, identify the customer) | `window.EshopChat.init({ siteKey, locale: 'cs', customer: { id, signature } })`, `EshopChat.open()`, `EshopChat.on('message', …)` |
| **npm package** | SPA sites (React, Vue, Next.js) | `npm i @<product>/widget` → `<ChatWidget siteKey="…" />` (a thin wrapper around the same web component) |
| **Web component** | Any framework | `<eshop-chat site-key="…"></eshop-chat>` |
| **iframe** | Sites with a strict Content Security Policy or maximum isolation | `<iframe src="https://chat.<product>/embed/<site_key>">` |
| **Headless REST/SSE API** | Sites that build their own chat UI, mobile apps, or Messenger and WhatsApp bridges later | `POST /v1/chat/sessions`, `POST /v1/chat/messages` (SSE) |

Requirements for custom sites: the site's domain must be in the allowed origins for its `site_key`, and sites with a strict CSP must allow `script-src`/`connect-src` for the product's domains (show the exact CSP lines in the dashboard).

#### 5.6.2 How a custom website provides data

A custom site can use any combination of these options, chosen in the dashboard:

| Data | Generic option (works for any site) | Notes |
|---|---|---|
| Products, prices, stock | **Product feed URL**: Heureka/Zboží XML, Google Merchant XML/TSV, CSV, or a documented **JSON feed** schema. Fetched on a schedule. | The easiest option. Most e-shops already have a feed. |
| Products (real time) | **Push Ingestion API**: `PUT /v1/catalog/products/{externalId}`, `DELETE …`, bulk `POST /v1/catalog/products:batch` (API key per site) | For custom shops that want instant updates |
| Pages, FAQ, shipping and returns | **Website crawler** (sitemap.xml + allowed URL patterns), **upload** (PDF, DOCX, MD), or **push** `PUT /v1/content/{externalId}` | Respect robots.txt. Re-crawl on a schedule. |
| Order status | **Order lookup webhook**: the website implements one HTTPS endpoint defined by us, for example `POST {merchant_url}/eshop-chat/order-lookup` with `{orderNumber, email \| customerId}`. The request is signed with HMAC by us, and the website returns a fixed JSON shape. | Optional. Without it, the bot answers "contact the shop" for order questions. |
| Add to cart / checkout link | **Cart action contract**: the widget emits `EshopChat.on('add_to_cart', {sku, qty})` and the website's own JavaScript performs it. Alternatively, a deep-link template such as `https://shop.cz/cart/add?sku={sku}`. | No server integration needed |
| Logged-in customer | The site signs `customer.id` with its site secret (HMAC-SHA256) and passes it in `init()` | Enables personal answers safely |
| Handover to a human | E-mail, a webhook to the site's own system, or a helpdesk adapter | |

Publish these as a public **Integration Guide** with OpenAPI (REST), JSON Schema (feeds, webhooks), and example code in PHP, JavaScript and Python. This is also what custom-site developers will read.

#### 5.6.3 Adapter contract (prepared for future platforms)

`packages/connectors` defines one interface. Every integration implements it, and the core uses only the interface:

```ts
// packages/connectors/src/types.ts
export type Capability = 'catalog' | 'content' | 'orders' | 'cart' | 'customer' | 'webhooks';

export interface ConnectorManifest {
  id: string;                    // 'feed-heureka', 'custom-webhook', 'shoptet', 'shopify', ...
  name: string;
  capabilities: Capability[];
  configSchema: ZodSchema;       // what the merchant fills in the dashboard
  auth: 'none' | 'api_key' | 'oauth' | 'hmac';
}

export interface Connector {
  manifest: ConnectorManifest;
  install?(tenant: TenantCtx, config: unknown): Promise<void>;          // OAuth/addon install, webhook registration
  syncCatalog?(tenant: TenantCtx, since?: Date): AsyncIterable<CanonicalProduct>;
  syncContent?(tenant: TenantCtx): AsyncIterable<CanonicalPage>;
  lookupOrder?(tenant: TenantCtx, q: OrderQuery, customer?: VerifiedCustomer): Promise<CanonicalOrder | null>;
  cartAction?(tenant: TenantCtx, a: CartAction): Promise<CartActionResult>;   // or a client-side event
  handleWebhook?(tenant: TenantCtx, req: Request): Promise<void>;
  uninstall?(tenant: TenantCtx): Promise<void>;
}
```

Rules:
- **Canonical models** (`CanonicalProduct`, `CanonicalOrder`, …) live in `packages/contracts` and are versioned. Adapters map to them. Agent tools read only canonical data.
- **Tools are enabled by capability.** If a site has no `orders` capability, the `get_order_status` tool is not offered to the model, so the model never tries to use it.
- **Connector registry:** `connectors/registry.ts` lists the available adapters. Adding a platform means one folder, one registry line, and contract tests. The core needs no edits.
- **Contract tests:** a shared test suite (`connectors/testkit`) that every adapter must pass, using recorded fixtures.
- **Order of delivery:** (1) generic feed + crawler + script tag, which covers every website; (2) custom order-lookup webhook + push API; (3) Shoptet; (4) Shopify; (5) WooCommerce; (6) others on demand (PrestaShop, Upgates, Magento, BigCommerce, MCP/UCP-native shops).
- **Future-proofing for agentic commerce:** if a shop exposes an MCP or UCP endpoint, a single `mcp-generic` adapter can map its tools onto the capabilities. This is how new platforms can be supported without custom code.

---

## 6. Alternative stack: Python

Choose this if TypeScript on the backend does not suit you, or if local models, custom rerankers or heavy evaluation become core to the product.

**What stays TypeScript:** the widget and the dashboard. There is no realistic alternative for code that runs in the shopper's browser. Keep `packages/contracts` as a JSON Schema/OpenAPI source of truth and generate Pydantic models from it (`datamodel-code-generator`) to avoid drift.

| Area | Library | Notes |
|---|---|---|
| Runtime and tooling | **Python 3.12+**, **uv**, **ruff**, **mypy** (or pyright) | Strict typing is essential for Claude Code to work well |
| HTTP API | **FastAPI** + `uvicorn` | Async, SSE streaming (`StreamingResponse` or `sse-starlette`) |
| Agent and LLM | **Pydantic AI 2.x** + **`anthropic`** SDK | Type-safe tools and outputs. LangGraph 1.x only for complex multi-step flows. |
| UI stream | Your own encoder for the AI SDK UI message stream v1 (header `x-vercel-ai-ui-message-stream: v1`) | Lets the same widget work with either backend |
| MCP | **`mcp`** SDK v2 (FastMCP for servers) | Tier 1 |
| DB and migrations | **PostgreSQL + SQLAlchemy 2 (async) + Alembic**, RLS | SQLModel if you prefer Pydantic-style models |
| Vector search | **Qdrant** (`qdrant-client`), BGE-M3 via **FastEmbed** or TEI | Same design as §5.2 |
| Jobs | **Celery + Redis** (mature) or **arq** (async, simpler) | Catalogue sync, indexing |
| Observability | **OpenTelemetry + Langfuse** (or Pydantic Logfire) | |
| Evaluation | **pytest** + **Ragas** / **DeepEval** | The strongest evaluation ecosystem of all options |
| Tests | pytest, `respx`, testcontainers | Playwright for the widget stays in TypeScript |

Trade-offs compared with the recommended stack: two languages, two CI pipelines and duplicated contract types. Streaming concurrency per server is lower but sufficient (scale horizontally). In exchange you get the best AI tooling and easy experiments with local models.

---

## 7. Why the other languages were not chosen

- **PHP/Laravel** (3.20): the best SaaS scaffolding (billing, admin panels, queues), and `laravel/ai` plus `laravel/mcp` are solid. For a public, high-concurrency streaming product, though, PHP-FPM ties one worker to each open answer, the official MCP PHP SDK is Tier 3, and the widget is a separate JavaScript project anyway. **Use it** only for the WooCommerce/WordPress loader plugin, or if the product stays a small add-on for a few shops.
- **C#/.NET** (3.55): technically strong (Agent Framework 1.0, Tier 1 MCP, excellent performance). It loses on the widget, on e-shop integrations and on operational weight for a solo developer. A good choice for a .NET team.
- **Go** (3.45): the best runtime characteristics and a Tier 1 MCP SDK, but a thin agent/RAG ecosystem means writing more yourself. A good choice later for a high-throughput gateway.
- **Java/Kotlin** (3.30): Spring AI 2.0 is mature, but the Tier 2 MCP SDK and its heaviness for a one-person SaaS count against it.

---

## 8. What this changes in `ChatBot-Implementation-Guide.md`

| Guide part | Change for the standalone product |
|---|---|
| §1 Variant A (Dify) | **Drop it for the product.** It needs a commercial licence to run Dify for multiple shops. It can still serve as an internal prototype or benchmark. |
| §5 Architecture | Replace "Laravel (auth, RBAC)" with the **API service** (tenants, merchant users, visitor sessions). End users are anonymous shoppers or customers verified by the e-shop (§5.4 rule 3). |
| §5.3 Contracts | Add `tenant_id` to every table and payload. `acl_groups` become `visibility` (public / logged-in customer). |
| Phase S | S-01 (discover the existing app) becomes **"set up the monorepo"**. Add steps: **S-08 tenancy and RLS**, **S-09 widget and embed security**, **S-10 connector framework (§5.6.3) + generic adapters for any website (feed, crawler, push API, order-lookup webhook)**, **S-11 billing and usage metering**. |
| Variant B | Keep it as the design, implemented in **TypeScript** (§5) or **Python** (§6). B-09 MCP tools now call **e-shop connectors**, not Laravel. |
| §4 Costs | Same per-answer LLM economics. Add per-tenant budgets and price plans so that the LLM cost per conversation stays below what the merchant pays. |
| §9 Security | Add: public-endpoint abuse, cost attacks, shopper prompt injection, order-data verification, GDPR roles (you are the **processor** for each e-shop, so you need a DPA with each merchant). |

---

## 9. Instructions for Claude Code

```markdown
## E-shop chatbot – stack rules
- Stack decision: docs/ChatBot-Language-and-Stack.md (TypeScript monorepo, §5). Alternative (Python, §6) only if ADR says so.
- Implementation steps: docs/ChatBot-Implementation-Guide.md, adjusted by §8 of the stack document.
- Before coding a step: read the step and the related code, explain the plan, wait for approval.
- After coding: explain what changed and why, list alternatives you considered, run tests.
- Always: TypeScript strict mode; Zod schemas in packages/contracts; every DB query and vector search scoped by tenantId (RLS + mandatory parameter).
- Never: call paid APIs in tests, give tools write access without shopper confirmation, use rem units in the widget, ship the widget without Shadow DOM.
- Ask before: adding dependencies, creating cloud resources, registering apps on Shopify/Shoptet, sending data to external services.
- Check the live docs (Context7 or official) before using AI SDK, Mastra, MCP SDK, Qdrant, Drizzle, Shoptet/Shopify APIs. Pin exact versions.
- Commands: pnpm i; pnpm turbo build test lint; pnpm --filter widget dev; docker compose -f infra/docker-compose.yml up.
```

First tasks for Claude Code, in order:
1. ADR `0001-language-and-stack.md` (copy §1 and §4, record the decision).
2. Monorepo skeleton (§5.3) with CI (lint, typecheck, test) and `docker-compose` for Postgres, Redis and Qdrant.
3. `packages/db`: tenants, merchant users, sites (`site_key`, allowed origins), conversations, messages, usage. RLS policies plus cross-tenant tests.
4. `apps/api`: visitor session endpoint plus a streamed chat endpoint with a fake model. `apps/widget`: chat bubble with Shadow DOM, tested with Playwright on three host-page fixtures.
5. `packages/connectors`: the adapter contract and testkit (§5.6.3), then the generic adapters: product feed (Heureka/Google/CSV/JSON), crawler, push Ingestion API.
6. Replace the fake model with AI SDK + Claude. Add product retrieval, then evaluate on a **custom demo website** first, then on platform test shops.
7. Order-lookup webhook contract + HMAC customer identity, documented in the public Integration Guide (OpenAPI + JSON Schema).
8. Platform adapters one by one (Shoptet → Shopify → WooCommerce), each passing the connector testkit.

---

## 10. Sources

Checked 8 Dec 2026.

- GitHub Octoverse 2025 (TypeScript #1; Python leads AI repositories): https://github.blog/news-insights/octoverse/octoverse-a-new-developer-joins-github-every-second-as-ai-leads-typescript-to-1/
- Octoverse 2026 summary: https://www.techrepublic.com/article/news-github-octoverse-2026-typescript-rust/
- MCP SDK tiers (2026-07-28 spec): https://modelcontextprotocol.io/docs/sdk · SDK betas: https://blog.modelcontextprotocol.io/posts/sdk-betas-2026-07-28/
- Anthropic client SDKs: https://platform.claude.com/docs/en/api/client-sdks
- Anthropic acquires Bun: https://www.anthropic.com/news/anthropic-acquires-bun-as-claude-code-reaches-usd1b-milestone
- AI SDK 7: https://vercel.com/blog/ai-sdk-7 · AI SDK 7.1: https://vercel.com/blog/ai-sdk-7-1 · stream protocol: https://ai-sdk.dev/docs/ai-sdk-ui/stream-protocol
- Mastra 1.0: https://mastra.ai/blog/announcing-mastra-1
- Pydantic AI vs LangGraph: https://www.zenml.io/blog/pydantic-ai-vs-langgraph · https://pydantic.dev/articles/best-python-ai-agent-frameworks
- Microsoft Agent Framework 1.0: https://devblogs.microsoft.com/agent-framework/microsoft-agent-framework-version-1-0/
- Spring AI 2.0 GA: https://visualstudiomagazine.com/articles/2026/06/29/spring-ai-2-0-goes-ga-giving-java-developers-a-more-mature-ai-app-stack.aspx
- PHP AI ecosystem: https://maketocreate.com/build-an-ai-agent-in-php-or-laravel-5-libraries-40-lines-2026/ · Laravel AI SDK: https://laravel.com/docs/ai-sdk
- Dify licence (multi-tenant restriction): https://github.com/langgenius/dify/blob/main/LICENSE
- Shopify Storefront MCP / AI agent template: https://shopify.dev/docs/apps/build/storefront-mcp · https://github.com/Shopify/shop-chat-agent
- Universal Commerce Protocol vs ACP: https://dev.to/ucptools/ucp-vs-acp-in-2026-a-technical-comparison-of-ai-commerce-protocols-50j7
- Shoptet API and addons: https://developers.shoptet.cz/dokumentace/ · https://shoptet-developers.vercel.app/addons/documentation/basic-information-about-api
- Embeddable widgets with Preact + Shadow DOM: https://dev.to/companycam/build-an-embeddable-widget-using-preact-and-the-shadow-dom-33lm · pitfalls on real storefronts: https://dev.to/omar_bni_f6856a8bb0e021e9/everything-that-broke-while-shipping-an-embeddable-ai-widget-5h4g
- Hono vs Fastify vs NestJS: https://encore.dev/articles/nestjs-vs-fastify-vs-hono
- pgvector vs Qdrant for multi-tenant RAG: https://render.com/articles/multi-tenant-rag-postgresql-pgvector · https://qdrant.tech/blog/pgvector-tradeoffs/
- Python vs TypeScript for AI products (opinion pieces, for balance): https://www.kunalganglani.com/blog/python-vs-typescript-for-ai · https://blaxel.ai/blog/typescript-vs-python-ai-agents
