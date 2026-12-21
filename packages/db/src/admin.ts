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

/**
 * Applies pending migrations, then makes sure the app's login user exists with app rights only, and
 * the metrics login user (Grafana, B-11) with read rights on the metrics_* views only, when given.
 */
export async function migrateDatabase(
  ownerUrl: string,
  appUrl: string,
  metricsUrl?: string,
): Promise<void> {
  await withOwner(ownerUrl, async (db, client) => {
    await migrate(db, { migrationsFolder: MIGRATIONS });
    await ensureLoginUser(client, appUrl, 'chat_app', 'DATABASE_URL');
    if (metricsUrl) {
      if (new URL(metricsUrl).username === new URL(appUrl).username) {
        throw new Error('METRICS_DATABASE_URL must not use the app user');
      }
      await ensureLoginUser(client, metricsUrl, 'chat_metrics', 'METRICS_DATABASE_URL');
    }
  });
}

async function ensureLoginUser(
  client: pg.Client,
  loginUrl: string,
  group: 'chat_app' | 'chat_metrics',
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
