import { testDatabaseUrls } from '../src/testing.ts';

export const TEST_SUFFIX = 'db';
export const {
  owner: OWNER_URL,
  app: APP_URL,
  metrics: METRICS_URL,
  auth: AUTH_URL,
} = testDatabaseUrls(TEST_SUFFIX);
