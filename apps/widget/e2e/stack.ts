import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createTestDatabase, createTestShop, testDatabaseUrls } from '@eshop-chat/db/testing';

/** Starts the API with a fresh test database, and the host pages that embed the widget. */
const API = 'http://127.0.0.1:18787';
const PAGES = 'http://127.0.0.1:15173';

await createTestDatabase('widget');
const urls = testDatabaseUrls('widget');
const shop = await createTestShop(urls.owner, {
  allowedOrigins: [PAGES],
  name: 'Testovací obchod',
  settings: {
    handover: { email: 'info@shop.example', phone: '+420 123 456 789', openingHours: 'Po–Pá 8–16' },
    privacyUrl: `${PAGES}/privacy`,
  },
});

const keys = generateKeyPairSync('ed25519', {
  privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  publicKeyEncoding: { type: 'spki', format: 'der' },
});
const api = spawn(process.execPath, ['src/main.ts'], {
  cwd: fileURLToPath(new URL('../../api', import.meta.url)),
  stdio: 'inherit',
  env: {
    PATH: process.env.PATH,
    API_PORT: new URL(API).port,
    DATABASE_URL: urls.app,
    REDIS_URL: 'redis://127.0.0.1:16379/1',
    JWT_PRIVATE_KEY: keys.privateKey.toString('base64'),
    JWT_PUBLIC_KEY: keys.publicKey.toString('base64'),
    SECRETS_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    ANSWER_MODEL: 'fake',
    FAKE_SHOP_URL: PAGES,
    RATE_LIMIT_SESSIONS_PER_IP: '100000',
    RATE_LIMIT_MESSAGES_PER_VISITOR: '100000',
    RATE_LIMIT_MESSAGES_PER_IP: '100000',
    RATE_LIMIT_MESSAGES_PER_TENANT: '100000',
    // All browsers come from one address: without these, the bot check (B-08) would stop them.
    RATE_LIMIT_MESSAGES_PER_VISITOR_DAY: '100000',
    RATE_LIMIT_MESSAGES_PER_IP_DAY: '100000',
    CHALLENGE_SESSIONS_PER_IP_HOUR: '100000',
    CHALLENGE_MESSAGES_PER_IP_DAY: '100000',
  },
});
process.once('exit', () => api.kill());
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => process.exit());

while (
  !(await fetch(`${API}/healthz`).then(
    (r) => r.ok,
    () => false,
  ))
) {
  await new Promise((resolve) => setTimeout(resolve, 100));
}

const file = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
createServer((request, response) => {
  const name = new URL(request.url ?? '/', PAGES).pathname.slice(1);
  if (name === 'widget.js') {
    response.writeHead(200, { 'content-type': 'text/javascript' });
    return response.end(file('../dist/widget.js'));
  }
  if (name.startsWith('img/')) {
    response.writeHead(200, { 'content-type': 'image/svg+xml' });
    return response.end('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  }
  const known = ['plain', 'shoptet', 'woocommerce'].includes(name) ? name : 'product';
  const html = file(`./pages/${known}.html`).replaceAll('{{SITE_KEY}}', shop.siteKey);
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    // The strictest page: no inline styles or scripts. What a shop must allow is in the README.
    ...(known === 'woocommerce'
      ? {
          'content-security-policy': `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src ${API}`,
        }
      : {}),
  });
  response.end(html);
}).listen(Number(new URL(PAGES).port), '127.0.0.1');
