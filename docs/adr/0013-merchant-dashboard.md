# 0013 Merchant dashboard: accounts, onboarding and the merchant API

- Status: Accepted with assumptions
- Date: 2026-12-21
- Decisions: guide v2 §6 B-12; ADR 0005 (one tenant = one merchant); owner decisions of 2026-12-21:
  open sign-up with a small trial budget, Czech and English (Czech first), Mailpit now and a real
  e-mail provider later, the retention job as its own step right after B-12; owner approval of the
  packages (Better Auth, nodemailer, TanStack Router/Query, Tailwind 4, shadcn/ui) and the Mailpit service

## Context

B-12 asks for Better Auth with organisations, an onboarding (site → allowed origins → script tag and CSP
→ feed or crawler), settings (tone, language, topics, handover contact, opening hours), a conversation
list with feedback, and a usage and budget view. It is done when a new merchant can go from sign-up to
a working widget on a test page without operator help.

Before B-12, tenants, sites, sources, keys and site secrets were made by the operator with CLIs. The app
database user could read but not write `tenants` (B-02), and every tenant query went through
`withTenant()` with RLS. Budget alerts (B-08) were written to the `budget_alerts` outbox with nobody to
send them to the merchant.

## Decision

1. **Better Auth 1.7.31 in the API**, mounted at `/api/auth/*`, with e-mail and password and the
   organization plugin. One organisation is one merchant team is one tenant (ADR 0005). The dashboard
   (`apps/dashboard`) calls `/api/auth` and `/v1/merchant` on **its own origin**: the Vite proxy locally,
   the reverse proxy in production. So the session cookie (`eshop-chat.*`, HttpOnly, SameSite=Lax,
   Secure in production) is first-party and the chat API's CORS stays as it was.
   - E-mail must be verified before the first sign-in. Passwords: at least 10 characters (`ASSUMPTION:`),
     scrypt. Sessions last 7 days.
   - Better Auth's origin and CSRF checks are on, also under `NODE_ENV=test` (where Better Auth would
     skip them). Every `/v1/merchant` write must come from the dashboard's origin as well.
   - Rate limits per client IP, stored in Postgres (`ASSUMPTION:`): sign-in 5 per minute; sign-up,
     password reset and verification e-mails 5 per hour; invitations 20 per hour; anything else 100 per
     minute. The IP is the one the API already trusts (`TRUSTED_PROXY_HOPS`), passed in our own header.
     `AUTH_RATE_LIMIT_FACTOR` multiplies them for browser tests only and must be 1 in production.
   - Telemetry off.
2. **Accounts live in their own schema and user.** The `auth` schema (user, session, account,
   verification, organization, member, invitation, rate_limit) is reachable only by a new login user,
   `DATABASE_AUTH_URL` (member of `chat_auth`). It cannot read shop data, and the app user cannot read
   accounts. `migrate` refuses an auth user that shares its name with the app or metrics user or the owner.
3. **Tenants are made by a function, not by the app user.** `sync_merchant_tenant()` (SECURITY DEFINER,
   owned by `chat_tenant_writer`) runs when an organisation is created or renamed. It creates a tenant
   with `plan = 'trial'` and a **$2 monthly budget** (`ASSUMPTION:` owner decision "small trial budget";
   the cap stops answers, it is not a charge), or only renames it. It cannot touch the operator's
   tenants (those have no organisation). `resolve_merchant_tenant()` maps an organisation to its tenant.
   Each merchant request re-checks membership in Postgres and then uses `withTenant()`: RLS stays the
   boundary.
4. **One owned organisation per account** (`ASSUMPTION:`); a person can still be invited into others.
   Organisations cannot be deleted from the dashboard: tenant deletion is the retention step's job.
   Roles: owner and admin can change things; member can only look.
5. **Merchant API `/v1/merchant`** (Zod contracts in `packages/contracts/src/merchant.ts`): `me`; sites
   (at most 5 per tenant, `ASSUMPTION:`), their allowed origins, language and settings; the script tag
   and CSP lines; data sources (feed or crawler, at most 10 per site, `ASSUMPTION:`; source settings are
   stored encrypted as before and never shown again, only their URL); "sync now"; site secret, order
   lookup URL and push API keys (each secret shown once); conversations with cursor paging and a
   feedback filter; usage of the month and by day. The CLIs share the same code (`site-admin.ts`).
6. **Settings that reach the model.** `tone` (neutral, friendly, formal) and up to 10 extra `topics`
   (80 characters each) go into the `<shop>` block of the prompt as data, with line breaks and `<>`
   removed. The rules say tone never changes them. `PROMPT_VERSION` changes.
7. **E-mail through SMTP (nodemailer 10.6.8).** Locally Mailpit 1.35.1 (`docker compose`, UI on
   http://127.0.0.1:18025) keeps every e-mail on the machine. Texts are plain text in Czech and English,
   in the user's language. The worker sends the merchant's **budget e-mails** (80 % and 100 %) from the
   `budget_alerts` outbox to verified owners and admins, then marks them sent. The production provider
   is still to choose (data-protection.md §10).
8. **Dashboard:** React 19, TanStack Router and Query, Tailwind 4 with shadcn/ui components (copied into
   the repo), Czech first and English, `cs`/`en` remembered in the browser and on the account (for
   e-mails). Shoppers' and the model's text is shown as plain text, never as HTML.
9. **Done-when test:** `apps/dashboard/e2e` (part of `pnpm e2e`) signs up, confirms the link from Mailpit,
   creates the shop and website, adds a feed, waits for the worker's sync, puts the copied script tag on
   a test page and gets an answer from the fake model, in Chromium and Firefox. A second test covers the
   English dashboard and the password reset.

## Alternatives considered

- **Auth.js or Lucia:** Auth.js has no organisations; Lucia is now a guide, not a library. Better Auth was
  already the stack choice (brief §5) and has organisations, invitations and rate limits built in.
- **Cookies across origins (dashboard calling the API directly):** needs SameSite=None and CORS with
  credentials on the API. A same-origin proxy keeps cookies first-party and the chat CORS unchanged.
- **Auth tables in `public` with the app user:** simpler, but the app user would read password hashes and
  sessions, and a bug in a shop query could reach them. A separate schema and user cost one variable.
- **Letting the app user insert tenants:** would let any API bug create or rename tenants, including the
  operator's. The function does one narrow thing.
- **A transactional e-mail API now (Postmark, Resend):** the owner chose Mailpit now; SMTP keeps the
  choice open (any provider offers SMTP).
- **Next.js for the dashboard:** a server we do not need; the dashboard is a static SPA behind the API.

## Consequences

- New variables: `DATABASE_AUTH_URL`, `BETTER_AUTH_SECRET` (both or neither; without them sign-in and
  the merchant API are off), `BETTER_AUTH_URL` (https in production), `SMTP_URL`, `MAIL_FROM`,
  `WIDGET_SCRIPT_URL`, `API_PUBLIC_URL`, `AUTH_RATE_LIMIT_FACTOR`; the worker's `SCAN_EVERY_MS`.
- New roles `chat_auth` and `chat_tenant_writer`; migrations 0013–0015.
- A paid smoke evaluation is due because the prompt changed.
- Not yet: choosing shorter retention per merchant (data-protection.md §5) and deleting a tenant come
  with the retention step; billing and plan changes with B-14; a production e-mail provider before B-13.
