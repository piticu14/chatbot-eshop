import pg from 'pg';
import { migrateDatabase } from '../src/admin.ts';
import { APP_URL, MAINTENANCE_URL, OWNER_URL, TEST_DATABASE } from './urls.ts';

export default async function setup(): Promise<void> {
  const client = new pg.Client({ connectionString: MAINTENANCE_URL });
  try {
    await client.connect();
  } catch (cause) {
    throw new Error(
      'Database tests need Postgres: docker compose -f infra/docker-compose.yml up -d --wait postgres',
      { cause },
    );
  }
  try {
    await client.query(`drop database if exists ${TEST_DATABASE} with (force)`);
    await client.query(`create database ${TEST_DATABASE}`);
  } finally {
    await client.end();
  }
  await migrateDatabase(OWNER_URL, APP_URL);
}
