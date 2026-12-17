import { defineConfig } from 'vitest/config';

// One database and timing-sensitive queue tests: files run one after another, as in packages/db.
export default defineConfig({
  test: { globalSetup: './test/global-setup.ts', fileParallelism: false },
});
