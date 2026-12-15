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

/** Applies pending migrations, then makes sure the app's login user exists with app rights only. */
export async function migrateDatabase(ownerUrl: string, appUrl: string): Promise<void> {
  await withOwner(ownerUrl, async (db, client) => {
    await migrate(db, { migrationsFolder: MIGRATIONS });
    await ensureAppUser(client, appUrl);
  });
}

async function ensureAppUser(client: pg.Client, appUrl: string): Promise<void> {
  const url = new URL(appUrl);
  const name = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  if (!name || !password) throw new Error('DATABASE_URL needs a user name and a password');
  if (name === client.user) throw new Error('DATABASE_URL must not use the owner user');

  const user = client.escapeIdentifier(name);
  const existing = await client.query('select from pg_roles where rolname = $1', [name]);
  if (existing.rowCount === 0) {
    await client.query(`create role ${user} login nosuperuser nobypassrls nocreatedb nocreaterole`);
  }
  await client.query(`alter role ${user} password ${client.escapeLiteral(password)}`);
  await client.query(`grant chat_app to ${user}`);
}
