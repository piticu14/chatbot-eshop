# 0001 Product and users

- Status: Accepted
- Date: 2026-12-14
- Decisions: D-01, D-02, D-07, D-08 (guide v2 §2)

## Context

The project started (26 Nov 2026, `brief/archive/ChatBot.md`) as an internal assistant for employees
inside an existing Laravel admin. On 8 Dec 2026 the goal changed: the chatbot is a **standalone product**
that many independent e-shops add to their storefronts. The older documents were not aligned with this;
guide v2 and `docs/DOCUMENT-MAP.md` resolve it.

## Decision

1. **Users (D-01).**
   - **Shoppers** use a widget on a merchant's storefront. They are anonymous visitors, optionally customers
     verified by the shop (HMAC signature, ADR 0005).
   - **Merchants** (our customers; each organisation is one tenant) use a merchant dashboard.
   - **Operators** (us) use an internal admin with a separate role.
2. **Product shape (D-02).** A standalone multi-tenant SaaS with a **platform-agnostic core** and adapters
   (stack doc §5.6). The core works only with canonical data (products, pages, orders) and capabilities
   (`catalog`, `content`, `orders`, `cart`, `customer`, `webhooks`). Any website can use it through a
   script tag and generic data sources (feed, crawler, push API, order-lookup webhook). Platform
   connectors (Shoptet, Shopify, WooCommerce) are optional adapters.
3. **What it does:** finds products in the shop's catalogue, answers shop-policy questions from the
   shop's own pages with a source link, and checks order status for verified customers only; hands over
   to a human when it cannot help.
4. **Languages (D-07, decided default).** Czech first, English second. Per-site default locale; the bot
   answers in the shopper's language.
5. **Actions (D-08, decided default).** Answers plus **read-only** tools. "Add to cart" is a client-side
   event (`EshopChat.on('add_to_cart', …)`) that always needs the shopper's click. No tool writes to the
   shop's backend in the MVP.
6. **Topic scope (owner decision, 2026-12-14).** The bot answers **only questions about the e-shop**:
   its products, its policies and its orders. Everything else is politely refused, with a pointer back to
   what the bot can help with. This includes homework, coding, weather, general knowledge and
   competitors' prices. It applies to the system prompt (A-04, B-07) and the topic guard (B-08). It is
   measured by the `out_of_scope` cases.

## Alternatives considered

- **Internal employee assistant on Laravel** (original brief, guide v1). Rejected: the product goal
  changed; it is now sold to many shops.
- **Platform-specific app first (e.g. a Shopify-only app).** Rejected: it would tie the core to one
  platform. Most Czech shops already publish Heureka/Zboží feeds, so a generic feed + crawler + script tag
  covers every website first.
- **Write-capable agent (cart, checkout, returns from chat).** Rejected for the MVP: highest risk surface
  (prompt injection from product data, fraud) with little evidence of need yet.

## Consequences

- Tenant isolation, a public cost surface and untrusted shop content become core concerns (ADR 0005,
  guide §4.3).
- All material about employees, Laravel RBAC and company documents is history only.
- Every feature must work through canonical models and capabilities; a new platform is a new adapter,
  never a core change.
