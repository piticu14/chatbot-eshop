import { migrateDatabase } from '../admin.ts';
import { requiredEnv } from './env.ts';

// Optional login users, created only when set: Grafana (B-11) and merchant accounts (B-12).
await migrateDatabase(requiredEnv('DATABASE_MIGRATION_URL'), {
  app: requiredEnv('DATABASE_URL'),
  metrics: process.env.METRICS_DATABASE_URL || undefined,
  auth: process.env.DATABASE_AUTH_URL || undefined,
});
console.log('Migrations applied');
