import { defineConfig, devices } from '@playwright/test';

/**
 * Runs the built widget against the real API, Postgres and Redis with the fake model. The browsers run
 * in Docker (infra/docker-compose.yml, profile `e2e`), so this machine needs no browser packages.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  workers: 4,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  use: {
    connectOptions: { wsEndpoint: 'ws://127.0.0.1:15300/', exposeNetwork: '<loopback>' },
    locale: 'cs-CZ',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'iphone', use: { ...devices['iPhone 15'] } },
  ],
  webServer: {
    command: 'node e2e/stack.ts',
    url: 'http://127.0.0.1:15173/plain',
    stdout: 'pipe',
    timeout: 60_000,
  },
});
