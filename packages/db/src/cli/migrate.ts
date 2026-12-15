import { migrateDatabase } from '../admin.ts';
import { requiredEnv } from './env.ts';

await migrateDatabase(requiredEnv('DATABASE_MIGRATION_URL'), requiredEnv('DATABASE_URL'));
console.log('Migrations applied');
