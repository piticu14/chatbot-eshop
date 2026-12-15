/**
 * Tests use their own database and app user on the local Postgres (infra/docker-compose.yml), never
 * the development database.
 */
const SERVER = '127.0.0.1:15432';
export const TEST_DATABASE = 'eshop_chat_test';
export const MAINTENANCE_URL = `postgres://eshop_owner:local-dev-only@${SERVER}/postgres`;
export const OWNER_URL = `postgres://eshop_owner:local-dev-only@${SERVER}/${TEST_DATABASE}`;
export const APP_URL = `postgres://eshop_app_test:local-test-only@${SERVER}/${TEST_DATABASE}`;
