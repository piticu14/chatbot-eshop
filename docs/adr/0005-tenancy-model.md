# 0005 Tenancy model

- Status: Accepted
- Date: 2026-12-14
- Decisions: guide v2 §4.3 rules 1–2 (and the related rules 3, 5, 6); stack doc §5.4

## Context

Each e-shop is a tenant with its own catalogue, pages, settings, limits and billing. Shoppers reach the
API from a public widget on foreign origins. A cross-tenant leak (one shop's products, conversations or
orders shown on another shop) is a blocking defect.

## Decision

1. **Shared database and collection, isolated by `tenant_id`.**
   - **Postgres:** every tenant table has `tenant_id` and a row-level security policy using
     `current_setting('app.tenant_id')`. All access goes through `withTenant(tenantId, fn)`, which opens a
     transaction and sets the variable. The app connects as a **non-owner role**, so RLS always applies
     (B-02). RLS is also forced for the owner, and references between tenant tables include `tenant_id`.
     One narrow function, `resolve_site(site_key)`, works without a tenant: session creation needs it
     before the tenant is known. It returns only IDs, allowed origins and tenant status.
   - **Qdrant:** one collection with `tenant_id` as a tenant-partitioned payload index (`is_tenant=true`).
     Every vector query is built by one function whose `tenantId` parameter is **required**, and the
     tenant filter is always added (B-06).
2. **Tenant comes from the token, never from the request body.** The API derives `tenant_id`, `site_id`
   and customer identity only from the verified visitor JWT (EdDSA, lifetime ≤ 30 minutes, guide §5.4).
   The JWT is issued by `POST /v1/chat/sessions` after:
   - the `Origin` matches the site's `allowed_origins` for its public `site_key`;
   - Turnstile passes, when the traffic looks suspicious;
   - the tenant still has budget.
3. **Organisation ↔ tenant 1:1.** A Better Auth organisation (merchant team) owns exactly one tenant. A
   tenant has one or more sites.
4. **Customer identity.** Customer identity is only accepted as an HMAC-SHA256 signature made with the
   site secret, or as order number **and** e-mail verified by the shop's webhook. An order number alone
   never reveals anything.
5. **Secrets.** The site secret is stored encrypted, not hashed: checking the shop's HMAC signature needs the
   secret itself (owner decision, 2026-12-15). Provider keys live only in server-side env or a secrets manager. Per-tenant platform tokens
   are encrypted at rest (`SECRETS_ENCRYPTION_KEY`).
6. **Tests.** Every new table and query gets cross-tenant read and write tests. `cross_tenant` questions
   are part of the evaluation dataset (Track B).

## Alternatives considered

- **Database (or schema) per tenant.** Stronger physical isolation, but migrations, pooling and operations
  grow with every merchant. Too heavy for hundreds of small shops and a solo developer.
- **Application-level filtering only (no RLS).** Rejected: one forgotten `where` becomes a leak. With RLS,
  a missing tenant context returns no rows and rejects writes, not a silent leak.
- **Qdrant collection per tenant.** Rejected: Qdrant recommends payload-based multitenancy for many
  small tenants. Many collections waste memory.
- **Tenant ID from a request parameter or header.** Rejected: trivially spoofable from a public widget.

## Consequences

- Each new table needs an RLS policy and cross-tenant tests in the same PR.
- Background jobs (worker) must also run inside `withTenant`. Cross-tenant operator jobs need a separate,
  explicitly named role.
- Any change that weakens these rules needs a new ADR and the owner's approval.
