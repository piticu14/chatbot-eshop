# 0014 Retention and shop deletion

- Status: Accepted with assumptions
- Date: 2026-12-21
- Decisions: data-protection.md §5 (owner decision 2026-12-14: 180 days for conversations, 30 for
  tool calls, shorter periods allowed, deletion within 30 days of contract end) and §7; owner
  decisions of 2026-12-21: this step right after B-12, a 14-day grace period for a deleted shop, and
  the full scope (nightly job, per-shop retention, shop deletion, deleting one conversation)

## Context

Nothing was ever deleted. Conversations, tool calls, removed products and pages (only marked
`deleted_at`), expired sessions, e-mail links, invitations and sign-in counters (with IP addresses)
piled up. Merchants could not choose a shorter retention or delete their shop, and a shopper's request
to delete their conversation (§7) needed the operator.

## Decision

1. **A nightly job in the worker** (BullMQ job scheduler `retention-daily`, 02:30 UTC, one run for all
   worker processes; `pnpm --filter worker retention` runs it now). In this order:
   - shops whose grace period is over (below);
   - for each tenant, inside its own `withTenant()` transaction: conversations whose last message is
     older than the tenant's retention (their messages and tool calls go with them); tool calls older
     than 30 days; removed products and pages older than 30 days that are already out of the search
     index;
   - expired sessions, verification links and invitations, and rate-limit rows older than 24 hours.
   Counts are logged, never content. A failure for one tenant does not stop the others; the next night
   retries.
2. **Per-tenant retention** `tenants.retention_days`, 30 to 180 (default 180, CHECK constraint). Owners
   and admins choose 30, 60, 90 or 180 days in the dashboard (`PUT /v1/merchant/retention`). Tool-call
   logs stay at 30 days.
3. **Deleting a shop.** The owner types the shop's name (`POST /v1/merchant/deletion`). The tenant
   becomes `closed` with `delete_after` = now + **14 days** (owner decision): the widget, push API and
   merchant API stop at once (they already refuse a non-active tenant). The owner can undo it until
   then (`DELETE /v1/merchant/deletion`); a shop the operator suspended or closed cannot be reopened
   this way. After the date the job removes the search-index points of each site, then the
   organisation with its members and invitations and every member's account that belongs to no other
   organisation, then the tenant row, which takes all its rows with it (ON DELETE CASCADE). In this
   order a failure leaves the shop listed for the next night.
4. **Deleting one conversation** (`DELETE /v1/merchant/conversations/:id`, owners and admins), for a
   shopper's request through the merchant.
5. **Rights stay narrow.** The app user still cannot write `tenants`. Four functions owned by
   `chat_tenant_writer` (`set_merchant_retention`, `schedule_merchant_deletion`,
   `cancel_merchant_deletion`, `delete_merchant_tenant`) act only on tenants with an organisation; two
   owned by `chat_resolver` (`list_tenant_retention`, `list_due_tenant_deletions`) return IDs and
   numbers. The search index gets `removeSite(scope)`, which, like every Qdrant call, needs both tenant
   and site.

## Alternatives considered

- **One SECURITY DEFINER function that deletes old rows across all tenants:** fewer queries, but it
  would bypass RLS for the biggest delete we run. Per-tenant transactions keep the usual boundary.
- **Deleting a shop at once:** no way back after a mistake or a hasty decision; the owner chose 14 days.
- **Deleting accounts with the shop regardless of other memberships:** would remove a person's access to
  another shop they belong to.
- **Postgres `pg_cron`:** another extension to run and monitor; the worker already has a scheduler.

## Consequences

- Migrations 0016 (columns) and 0017 (functions and grants).
- Conversations older than 180 days are deleted by the first run in every environment, the demo shop
  included.
- An operator-made tenant (no organisation) is never deleted by the job; the operator deletes it by hand.
- Not covered: application-log rotation (14 days) and Langfuse retention (30 days) stay with the
  infrastructure (data-protection.md §5); Redis keys already expire.
