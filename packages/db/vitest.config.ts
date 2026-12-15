import { defineConfig } from 'vitest/config';

export default defineConfig({
  // One database for the whole run, rebuilt from zero in the global setup.
  test: { globalSetup: './test/global-setup.ts', fileParallelism: false },
});
