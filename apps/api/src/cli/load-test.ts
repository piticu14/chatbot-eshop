/**
 * Load test for B-08 ("2× the expected peak for 15 minutes shows no budget overrun").
 *
 *   pnpm --filter api load-test [--minutes 15] [--rate 10]
 *
 * Runs the real API (HTTP, Postgres with RLS, Redis) in this process against its own database
 * `eshop_chat_test_load`, which it drops and recreates, so the demo data is never touched. The model
 * is a stand-in that streams text and reports a random cost of $0.001–0.05 per answer after 0.5–4 s;
 * nothing paid is called. Ten shops: eight with budgets that run out during the run, two that never
 * do. 5 % of shoppers stop the answer half-way (a stopped answer still reports what it cost).
 *
 * At the end, for every shop: the month's recorded spend must not exceed its budget, and
 * `usage_daily` must equal the sum of the answers' own `cost_usd`. Exit code 1 otherwise.
 * ASSUMPTION (ADR 0009): the expected peak is 5 answers per second across all shops.
 */
import { generateKeyPairSync } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import type { AnswerModel, AnswerReport } from '@eshop-chat/agent';
import { connectDatabase, schema, sql } from '@eshop-chat/db';
import { createTestDatabase, createTestShop, testDatabaseUrls } from '@eshop-chat/db/testing';
import { serve } from '@hono/node-server';
import { createApp } from '../app.ts';
import { createRateLimiter } from '../rate-limit.ts';
import { connectRedis } from '../redis.ts';
import { createVisitorTokens } from '../visitor-token.ts';

const { values } = parseArgs({
  options: {
    minutes: { type: 'string', default: '15' },
    rate: { type: 'string', default: '10' },
    out: { type: 'string' },
  },
});
const minutes = Number(values.minutes);
const rate = Number(values.rate);
const CEILING = 0.05;
const ORIGIN = 'https://load.example';
const VISITORS_PER_SHOP = 40;
const CANCEL_SHARE = 0.05;

const urls = testDatabaseUrls('load');
await createTestDatabase('load');
const database = await connectDatabase({ url: urls.app, maxConnections: 20 });
const redis = await connectRedis(process.env.REDIS_URL ?? 'redis://127.0.0.1:16379');
const pair = generateKeyPairSync('ed25519', {
  privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  publicKeyEncoding: { type: 'spki', format: 'der' },
});
const tokens = await createVisitorTokens({
  privateKey: pair.privateKey.toString('base64'),
  publicKey: pair.publicKey.toString('base64'),
});

/** Streams a few words over 0.5–4 s, then reports a cost up to the ceiling. Stopped early: a share. */
const model: AnswerModel = {
  name: 'load-fake',
  async *stream({ signal, onReport }) {
    const cost = 0.001 + Math.random() * (CEILING - 0.001);
    const duration = 500 + Math.random() * 3500;
    const words = 20;
    let sent = 0;
    try {
      yield { type: 'status', activity: 'searching_products' };
      for (; sent < words; sent++) {
        await sleep(duration / words, undefined, { signal });
        yield { type: 'text', text: `slovo${sent} ` };
      }
    } finally {
      const report: AnswerReport = {
        model: 'claude-haiku-5-5',
        route: [],
        usage: { inputTokens: 5000, cacheReadTokens: 4000, cacheWriteTokens: 0, outputTokens: 300 },
        costUsd: cost * Math.max(0.2, sent / words),
        inferenceGeo: 'global',
        toolCalls: [],
        toolRounds: 0,
        limits: [],
        prefetch: null,
        stopReason: 'end_turn',
        unverifiedLinks: [],
        mismatchedLinks: [],
        sources: [],
      };
      onReport?.(report);
    }
  },
};

const huge = 1e9;
const app = createApp({
  config: {
    TRUSTED_PROXY_HOPS: 1,
    RATE_LIMIT_SESSIONS_PER_IP: huge,
    RATE_LIMIT_MESSAGES_PER_VISITOR: huge,
    RATE_LIMIT_MESSAGES_PER_IP: huge,
    RATE_LIMIT_MESSAGES_PER_TENANT: huge,
    RATE_LIMIT_PUSH_PER_SITE: huge,
    RATE_LIMIT_PUSH_PER_IP: huge,
    RATE_LIMIT_MESSAGES_PER_VISITOR_DAY: huge,
    RATE_LIMIT_MESSAGES_PER_IP_DAY: huge,
    CHALLENGE_SESSIONS_PER_IP_HOUR: huge,
    CHALLENGE_MESSAGES_PER_IP_DAY: huge,
    RATE_LIMIT_ORDER_LOOKUPS_PER_VISITOR_HOUR: huge,
    RATE_LIMIT_ORDER_LOOKUPS_PER_SITE_HOUR: huge,
    DEFAULT_TENANT_MONTHLY_BUDGET_USD: 10,
    ANSWER_MAX_COST_USD: CEILING,
    GLOBAL_DAILY_COST_LIMIT_USD: undefined,
    ANSWER_TIMEOUT_MS: 45_000,
  },
  database,
  rateLimiter: createRateLimiter(redis, `load-${crypto.randomUUID()}`),
  tokens,
  model,
});
const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
  const s = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve(s));
});
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const post = (path: string, body: object, token?: string, signal?: AbortSignal) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'x-forwarded-for': `198.18.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
    signal: signal ?? null,
  });

// Demand per shop ≈ answers × $0.0255 mean. With 10/s for 15 min, each shop gets about 900 answers,
// about $23: budgets of $2–15 run out at different times; $1,000 never does.
const budgets = [2, 4, 6, 8, 10, 12, 14, 15, 1000, 1000].map((b) => (b * minutes) / 15);
const shops = await Promise.all(
  budgets.map(async (monthlyBudgetUsd) => {
    const shop = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN], monthlyBudgetUsd });
    const visitors: string[] = [];
    for (let i = 0; i < VISITORS_PER_SHOP; i++) {
      const response = await post('/v1/chat/sessions', { siteKey: shop.siteKey });
      visitors.push(((await response.json()) as { token: string }).token);
    }
    return { ...shop, budget: monthlyBudgetUsd, visitors };
  }),
);

const counts = new Map<string, number>();
const count = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
const lateness: number[] = [];
const running = new Set<Promise<void>>();

async function one() {
  const shop = shops[Math.floor(Math.random() * shops.length)];
  if (!shop) return;
  const token = shop.visitors[Math.floor(Math.random() * shop.visitors.length)] ?? '';
  const stop = new AbortController();
  const cancel = Math.random() < CANCEL_SHARE;
  try {
    const response = await post('/v1/chat/messages', { text: 'Máte boty?' }, token, stop.signal);
    if (response.status !== 200) {
      const code = ((await response.json()) as { error?: { code?: string } }).error?.code;
      count(`refused ${response.status} ${code}`);
      return;
    }
    if (cancel) {
      await sleep(800);
      stop.abort();
      await response.text().catch(() => undefined);
      count('cancelled by shopper');
      return;
    }
    const text = await response.text();
    count(text.includes('"type":"finish"') ? 'answered' : 'stream ended without finish');
  } catch (error) {
    count(cancel ? 'cancelled by shopper' : `client error ${(error as Error).name}`);
  }
}

const started = Date.now();
const end = started + minutes * 60_000;
let sent = 0;
console.log(`load test: ${rate}/s for ${minutes} min, ${shops.length} shops, against ${base}`);
const progress = setInterval(() => {
  console.log(
    `${Math.round((Date.now() - started) / 1000)} s: ${sent} sent, ${running.size} running, ${JSON.stringify(Object.fromEntries(counts))}`,
  );
}, 60_000);
// Open loop: requests start on schedule, however long the earlier ones take.
while (Date.now() < end) {
  const due = started + (sent * 1000) / rate;
  const wait = due - Date.now();
  if (wait > 0) await sleep(wait);
  else lateness.push(-wait);
  sent++;
  const task = one().finally(() => running.delete(task));
  running.add(task);
}
const sendingS = (Date.now() - started) / 1000;
await Promise.all(running);
clearInterval(progress);
const elapsedS = (Date.now() - started) / 1000;

// The checks: per shop, recorded spend ≤ budget, and usage_daily = sum of answers' cost.
const rows = await Promise.all(
  shops.map((shop) =>
    database.withTenant(shop.tenantId, async (tx) => {
      const [usage] = await tx
        .select({
          cost: sql<string>`coalesce(sum(${schema.usageDaily.costUsd}), 0)`,
          answers: sql<string>`coalesce(sum(${schema.usageDaily.answers}), 0)`,
        })
        .from(schema.usageDaily);
      const [messages] = await tx
        .select({
          cost: sql<string>`coalesce(sum(${schema.messages.costUsd}), 0)`,
          pending: sql<string>`count(*) filter (where ${schema.messages.status} = 'pending')`,
        })
        .from(schema.messages);
      const alerts = await tx
        .select({ level: schema.budgetAlerts.level })
        .from(schema.budgetAlerts);
      return {
        budget: shop.budget,
        spent: Number(usage?.cost ?? 0),
        answers: Number(usage?.answers ?? 0),
        messagesCost: Number(messages?.cost ?? 0),
        pending: Number(messages?.pending ?? 0),
        alerts: alerts.map((a) => a.level).sort(),
      };
    }),
  ),
);
const overruns = rows.filter((r) => r.spent > r.budget + 1e-9);
const mismatched = rows.filter((r) => Math.abs(r.spent - r.messagesCost) > 1e-5);
const stuck = rows.filter((r) => r.pending > 0);
const p = (xs: number[], q: number) =>
  xs.length ? [...xs].sort((a, b) => a - b)[Math.ceil((q / 100) * xs.length) - 1] : 0;

const lines = [
  `# B-08 load test, ${new Date().toISOString().slice(0, 10)}`,
  '',
  `\`pnpm --filter api load-test --minutes ${minutes} --rate ${rate}\`: the real API (HTTP, Postgres with RLS, Redis) with a`,
  'stand-in model ($0.001–0.05 per answer, 0.5–4 s, 5 % stopped by the shopper). ASSUMPTION (ADR 0009): the',
  `expected peak is 5 answers/s, so ${rate}/s is ${rate / 5}× the peak.`,
  '',
  `- Requests sent: ${sent} in ${Math.round(sendingS)} s (${(sent / sendingS).toFixed(2)}/s), all finished after ${Math.round(elapsedS)} s; scheduler late by more than 100 ms: ${lateness.filter((l) => l > 100).length} times (p99 ${Math.round(p(lateness, 99) ?? 0)} ms).`,
  `- Outcomes: ${[...counts].map(([k, v]) => `${k} ${v}`).join(', ')}.`,
  `- **Budget overruns: ${overruns.length}** of ${rows.length} shops.`,
  `- usage_daily different from the answers' own cost: ${mismatched.length}; answers left pending: ${stuck.reduce((a, r) => a + r.pending, 0)}.`,
  '',
  '| Shop | Budget | Spent | Used | Answers | Alerts |',
  '|---:|---:|---:|---:|---:|---|',
  ...rows.map(
    (r, i) =>
      `| ${i + 1} | $${r.budget.toFixed(2)} | $${r.spent.toFixed(4)} | ${((r.spent / r.budget) * 100).toFixed(1)} % | ${r.answers} | ${r.alerts.join(', ') || '–'} |`,
  ),
  '',
];
const report = lines.join('\n');
console.log(`\n${report}`);
if (values.out) {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(values.out, report);
}

await new Promise((resolve) => server.close(resolve));
await database.close();
redis.disconnect();
process.exit(overruns.length || mismatched.length || stuck.length ? 1 : 0);
