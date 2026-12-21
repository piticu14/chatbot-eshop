import { defineConfig, devices } from '@playwright/test';

/**
 * A new merchant from sign-up to a working widget (B-12 "Done when"), against the real API, worker,
 * Postgres, Redis, Qdrant and Mailpit, with the fake model and the fake embedder (free). Browsers run in
 * Docker (infra/docker-compose.yml, profile `e2e`).
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  workers: 2,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  timeout: 120_000,
  use: {
    connectOptions: { wsEndpoint: 'ws://127.0.0.1:15300/', exposeNetwork: '<loopback>' },
    locale: 'cs-CZ',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
  ],
  webServer: {
    command: 'node e2e/stack.ts',
    url: 'http://127.0.0.1:15174/sign-in',
    stdout: 'pipe',
    timeout: 90_000,
  },
});
