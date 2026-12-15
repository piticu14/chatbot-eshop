import { withOwner } from '../admin.ts';
import { DEMO_SITE_KEY, seedDemo } from '../seed.ts';
import { requiredEnv } from './env.ts';

const url = requiredEnv('DATABASE_MIGRATION_URL');
if (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  throw new Error('The demo seed is for local databases only');
}
await withOwner(url, (db) => seedDemo(db));
console.log(`Demo tenant ready (site key ${DEMO_SITE_KEY})`);
