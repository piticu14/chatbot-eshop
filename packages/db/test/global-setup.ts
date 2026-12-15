import { createTestDatabase } from '../src/testing.ts';
import { TEST_SUFFIX } from './urls.ts';

export default () => createTestDatabase(TEST_SUFFIX);
