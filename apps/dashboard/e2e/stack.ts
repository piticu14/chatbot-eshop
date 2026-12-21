import { type ChildProcess, spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createTestDatabase, testDatabaseUrls } from '@eshop-chat/db/testing';

/**
 * The whole product on this machine for the dashboard test: API with sign-in, worker, the built
 * dashboard (vite preview, proxying to the API) and a test shop page that embeds the widget.
 */
export const API = 'http://127.0.0.1:18788';
export const DASHBOARD = 'http://127.0.0.1:15174';
export const SHOP = 'http://127.0.0.1:15175';

await createTestDatabase('dashboard');
const urls = testDatabaseUrls('dashboard');
const keys = generateKeyPairSync('ed25519', {
  privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  publicKeyEncoding: { type: 'spki', format: 'der' },
});
const secretsKey = randomBytes(32).toString('base64');
const app = (name: string) => fileURLToPath(new URL(`../../${name}`, import.meta.url));
const children: ChildProcess[] = [];
const start = (cwd: string, args: string[], env: Record<string, string>) => {
  const child = spawn(process.execPath, args, {
    cwd,
    stdio: 'inherit',
    env: { PATH: process.env.PATH ?? '', ...env },
  });
  children.push(child);
  return child;
};
process.once('exit', () => {
  for (const child of children) child.kill();
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => process.exit());

const common = {
  DATABASE_URL: urls.app,
  DATABASE_AUTH_URL: urls.auth,
  SECRETS_ENCRYPTION_KEY: secretsKey,
  SMTP_URL: 'smtp://127.0.0.1:11025',
  BETTER_AUTH_URL: DASHBOARD,
};
start(app('api'), ['src/main.ts'], {
  ...common,
  API_PORT: new URL(API).port,
  REDIS_URL: 'redis://127.0.0.1:16379/3',
  JWT_PRIVATE_KEY: keys.privateKey.toString('base64'),
  JWT_PUBLIC_KEY: keys.publicKey.toString('base64'),
  ANSWER_MODEL: 'fake',
  FAKE_SHOP_URL: SHOP,
  BETTER_AUTH_SECRET: randomBytes(32).toString('base64'),
  WIDGET_SCRIPT_URL: `${SHOP}/widget.js`,
  API_PUBLIC_URL: API,
  // All browsers come from one address.
  RATE_LIMIT_SESSIONS_PER_IP: '100000',
  RATE_LIMIT_MESSAGES_PER_IP: '100000',
  RATE_LIMIT_MESSAGES_PER_IP_DAY: '100000',
  CHALLENGE_SESSIONS_PER_IP_HOUR: '100000',
  CHALLENGE_MESSAGES_PER_IP_DAY: '100000',
  AUTH_RATE_LIMIT_FACTOR: '1000',
});
start(app('worker'), ['src/main.ts'], {
  ...common,
  REDIS_URL: 'redis://127.0.0.1:16379/4',
  QDRANT_URL: 'http://127.0.0.1:16333',
  QDRANT_COLLECTION: `e2e_dashboard_${Date.now()}`,
  // The shop page below serves the feed; it is on this machine.
  SYNC_ALLOW_PRIVATE_HOSTS: new URL(SHOP).host,
  SCAN_EVERY_MS: '2000',
});
start(app('dashboard'), ['node_modules/vite/bin/vite.js', 'preview'], {
  DASHBOARD_API_URL: API,
  DASHBOARD_PORT: new URL(DASHBOARD).port,
});

while (
  !(await fetch(`${API}/healthz`).then(
    (r) => r.ok,
    () => false,
  ))
) {
  await new Promise((resolve) => setTimeout(resolve, 100));
}

const widget = readFileSync(new URL('../../widget/dist/widget.js', import.meta.url), 'utf8');
const feed = readFileSync(
  new URL('../../../packages/connectors/test/fixtures/feed/heureka-valid.xml', import.meta.url),
);
/** Only our own script tag goes into the test page, as the merchant copied it. */
const SCRIPT_TAG =
  /^<script src="[^"<>]+" data-site-key="pk_live_[\w-]+" data-api-url="[^"<>]+" async><\/script>$/;

createServer((request, response) => {
  const url = new URL(request.url ?? '/', SHOP);
  if (url.pathname === '/widget.js') {
    response.writeHead(200, { 'content-type': 'text/javascript' });
    return response.end(widget);
  }
  if (url.pathname === '/feed.xml') {
    response.writeHead(200, { 'content-type': 'application/xml' });
    return response.end(feed);
  }
  const snippet = url.searchParams.get('snippet') ?? '';
  if (url.pathname === '/shop' && SCRIPT_TAG.test(snippet)) {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return response.end(
      `<!doctype html><html lang="cs"><head><meta charset="utf-8"><title>Kola Test</title></head><body><h1>Kola Test</h1>${snippet}</body></html>`,
    );
  }
  response.writeHead(404).end();
}).listen(Number(new URL(SHOP).port), '127.0.0.1');
