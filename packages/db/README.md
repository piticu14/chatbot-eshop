# Database (B-02)

Postgres schema, migrations and the only access path to tenant data (guide §5.2, ADR 0005).

```ts
const database = await connectDatabase({ url: process.env.DATABASE_URL });
const site = await database.resolveSite(siteKey); // before a tenant is known
await database.withTenant(tenantId, (tx) => tx.select().from(schema.products));
```

## Setup

```bash
cp -n .env.example .env
docker compose -f infra/docker-compose.yml up -d --wait
pnpm --filter @eshop-chat/db migrate   # tables, policies and the restricted app user
pnpm --filter @eshop-chat/db seed      # demo shop, local databases only
```

| Role | Used for |
|---|---|
| Owner (`DATABASE_MIGRATION_URL`) | Migrations and the seed. In production: not a superuser, but with `CREATEROLE`. |
| App user (`DATABASE_URL`) | api and worker. Member of `chat_app`; RLS always applies. |
| `chat_resolver` | Owns the cross-tenant lookups that return IDs only: `resolve_site()`, `resolve_api_key()`, `list_due_sources()`, `list_unindexed_sites()`. No login. |

## Adding a table

1. Add it to `src/schema.ts` with `tenantId`, `tenantIsolation()` and references that include `tenant_id`.
2. `pnpm --filter @eshop-chat/db generate --name=<change>` and read the SQL.
3. `… generate --custom --name=<change>_rls`: add `FORCE ROW LEVEL SECURITY` and the `GRANT` for `chat_app`.
4. Add it to `test/isolation.test.ts` and `test/fixtures.ts`. The tests fail if you skip any of this.

Never edit a migration that has been merged; add a new one.
