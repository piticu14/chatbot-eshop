import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import * as schema from './schema.ts';
import type { Db } from './tenant-scope.ts';

/** Owner-only operations. Deliberately not exported from the package. */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

export async function withOwner<T>(
  ownerUrl: string,
  fn: (db: Db, client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    return await fn(drizzle({ client, schema }), client);
  } finally {
    await client.end();
  }
}

export interface LoginUrls {
  /** DATABASE_URL: the app user, tenant data through RLS only. */
  app: string;
  /** METRICS_DATABASE_URL: the Grafana user (B-11), the metrics_* views only. */
  metrics?: string | undefined;
  /** DATABASE_AUTH_URL: the merchant-account user (B-12), the `auth` schema only. */
  auth?: string | undefined;
}

/**
 * Applies pending migrations, then makes sure each given login user exists with the rights of its
 * group only. Two variables may not share a user: one user would then have both sets of rights.
 */
export async function migrateDatabase(ownerUrl: string, urls: LoginUrls): Promise<void> {
  const users = [
    { url: urls.app, group: 'chat_app', variable: 'DATABASE_URL' },
    { url: urls.metrics, group: 'chat_metrics', variable: 'METRICS_DATABASE_URL' },
    { url: urls.auth, group: 'chat_auth', variable: 'DATABASE_AUTH_URL' },
  ] as const;
  const given = users.filter((u): u is (typeof users)[number] & { url: string } => !!u.url);
  for (const [i, user] of given.entries()) {
    const other = given.slice(0, i).find((u) => userName(u.url) === userName(user.url));
    if (other) throw new Error(`${user.variable} must not use the same user as ${other.variable}`);
  }
  await withOwner(ownerUrl, async (db, client) => {
    await migrate(db, { migrationsFolder: MIGRATIONS });
    for (const user of given) await ensureLoginUser(client, user.url, user.group, user.variable);
  });
}

const userName = (url: string) => decodeURIComponent(new URL(url).username);

async function ensureLoginUser(
  client: pg.Client,
  loginUrl: string,
  group: 'chat_app' | 'chat_metrics' | 'chat_auth',
  variable: string,
): Promise<void> {
  const url = new URL(loginUrl);
  const name = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  if (!name || !password) throw new Error(`${variable} needs a user name and a password`);
  if (name === client.user) throw new Error(`${variable} must not use the owner user`);

  const user = client.escapeIdentifier(name);
  const existing = await client.query('select from pg_roles where rolname = $1', [name]);
  if (existing.rowCount === 0) {
    await client.query(`create role ${user} login nosuperuser nobypassrls nocreatedb nocreaterole`);
  }
  await client.query(`alter role ${user} password ${client.escapeLiteral(password)}`);
  await client.query(`grant ${group} to ${user}`);
}
