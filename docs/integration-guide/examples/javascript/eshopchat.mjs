// E-shop chat: customer sign-in and the order-lookup webhook, for a Node.js shop server.
// No dependencies. Self-test: node eshopchat.mjs --self-test
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

// From the chat dashboard. Keep it on the server (environment variable or secret store).
const SITE_SECRET = process.env.ESHOPCHAT_SITE_SECRET ?? '';
const TOLERANCE_SECONDS = 300;

const hmacHex = (secret, text) =>
  createHmac('sha256', Buffer.from(secret, 'utf8')).update(text, 'utf8').digest('hex');

/** For EshopChat.init({ customer }): only for a customer who is signed in on your shop. */
export function signCustomer(secret, customerId, issuedAt = Math.floor(Date.now() / 1000)) {
  return {
    id: String(customerId),
    issuedAt,
    signature: hmacHex(secret, `${customerId}.${issuedAt}`),
  };
}

/** Checks the x-eshopchat-signature header against the raw request body. */
export function verifyWebhook(secret, header, rawBody, now = Math.floor(Date.now() / 1000)) {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? '');
  if (!match) return false;
  const timestamp = Number(match[1]);
  if (Math.abs(now - timestamp) > TOLERANCE_SECONDS) return false;
  const expected = Buffer.from(hmacHex(secret, `${timestamp}.${rawBody}`), 'hex');
  return timingSafeEqual(expected, Buffer.from(match[2], 'hex'));
}

/**
 * Answers one lookup. Return the order only if it exists AND the proof matches it; otherwise null,
 * without saying which part was wrong. Send only these fields: no prices, addresses or names.
 */
export function answerLookup(request, findOrder) {
  const order = findOrder(request.orderNumber);
  const proven =
    order &&
    ('customerId' in request
      ? order.customerId === request.customerId
      : order.email.trim().toLowerCase() === String(request.email).trim().toLowerCase());
  if (!proven) return { order: null };
  return {
    order: {
      number: order.number,
      status: order.status, // received|processing|shipped|delivered|cancelled|returned|unknown
      ...(order.statusText && { statusText: order.statusText }),
      ...(order.carrier && { carrier: order.carrier }),
      ...(order.trackingUrl && { trackingUrl: order.trackingUrl }),
      ...(order.expectedDelivery && { expectedDelivery: order.expectedDelivery }), // YYYY-MM-DD
      items: order.items.map((i) => ({ name: i.name, quantity: i.quantity })),
    },
  };
}

/** Your order-lookup URL, e.g. https://your-shop.example/eshopchat/order-lookup */
export function handler(findOrder) {
  return (req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      if (!verifyWebhook(SITE_SECRET, req.headers['x-eshopchat-signature'], raw)) {
        res.writeHead(401).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answerLookup(JSON.parse(raw), findOrder)));
    });
  };
}

function selfTest() {
  const v = JSON.parse(readFileSync(new URL('../../test-vectors.json', import.meta.url), 'utf8'));
  const check = (name, ok) => {
    if (!ok) throw new Error(`FAIL ${name}`);
    console.log(`ok ${name}`);
  };
  const c = signCustomer(v.siteSecret, v.customer.id, v.customer.issuedAt);
  check('customer signature', c.signature === v.customer.signature);
  const n = signCustomer(v.siteSecret, v.nonAscii.id, v.nonAscii.issuedAt);
  check('non-ASCII customer ID', n.signature === v.nonAscii.signature);
  const { header, body, timestamp } = v.webhook;
  check('webhook signature', verifyWebhook(v.siteSecret, header, body, timestamp));
  check('changed body refused', !verifyWebhook(v.siteSecret, header, `${body} `, timestamp));
  check('old call refused', !verifyWebhook(v.siteSecret, header, body, timestamp + 301));
  check('other secret refused', !verifyWebhook('ssk_other', header, body, timestamp));
  const order = {
    number: '2026001234',
    email: 'jana.novakova@example.com',
    customerId: 'cust-1001',
    status: 'shipped',
    items: [{ name: 'Boty', quantity: 1, price: 2290 }],
  };
  const find = (number) => (number === order.number ? order : undefined);
  const request = JSON.parse(body);
  check('matching e-mail answers', answerLookup(request, find).order?.status === 'shipped');
  check('no price sent', !('price' in answerLookup(request, find).order.items[0]));
  check(
    'wrong e-mail gets null',
    answerLookup({ ...request, email: 'x@example.com' }, find).order === null,
  );
  const byCustomer = { type: 'order_lookup', requestId: 'r', orderNumber: order.number };
  check(
    'other customer gets null',
    answerLookup({ ...byCustomer, customerId: 'c2' }, find).order === null,
  );
}

if (process.argv.includes('--self-test')) selfTest();
else if (process.argv.includes('--serve')) {
  // Replace with a lookup in your shop's database.
  const findOrder = () => undefined;
  createServer(handler(findOrder)).listen(8080);
}
