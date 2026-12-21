import { migrateDatabase } from '../admin.ts';
import { requiredEnv } from './env.ts';

// METRICS_DATABASE_URL is optional: the Grafana user (B-11), created only when set.
await migrateDatabase(
  requiredEnv('DATABASE_MIGRATION_URL'),
  requiredEnv('DATABASE_URL'),
  process.env.METRICS_DATABASE_URL || undefined,
);
console.log('Migrations applied');
