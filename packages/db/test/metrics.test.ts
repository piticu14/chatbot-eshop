import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, schema } from '../src/index.ts';
import { runWithTenant } from '../src/tenant-scope.ts';
import { createTenant, METRICS_VIEWS, type TenantFixture } from './fixtures.ts';
import { APP_URL, METRICS_URL, OWNER_URL } from './urls.ts';

/**
 * The operator dashboard's database access (B-11, ADR 0012): the Grafana user reads aggregates of
 * every tenant through the metrics_* views and nothing else, and the alert rules' SQL fires on the
 * thresholds of guide B-11.
 */

const PERMISSION_DENIED = '42501';
const RULES = new URL('../../../infra/grafana/provisioning/alerting/rules.json', import.meta.url);

interface AlertRule {
  uid: string;
  data: { refId: string; model: { rawSql?: string; conditions?: unknown } }[];
}
const rules: AlertRule[] = JSON.parse(readFileSync(RULES, 'utf8')).groups.flatMap(
  (g: { rules: AlertRule[] }) => g.rules,
);
const ruleSql = (uid: string) => {
  const rule = rules.find((r) => r.uid === uid);
  const query = rule?.data.find((d) => d.refId === 'A')?.model.rawSql;
  if (!query) throw new Error(`no SQL for alert rule ${uid}`);
  return query;
};
const threshold = (uid: string) => {
  const rule = rules.find((r) => r.uid === uid);
  const c = rule?.data.find((d) => d.refId === 'C')?.model.conditions as
    | { evaluator: { type: string; params: number[] } }[]
    | undefined;
  return c?.[0]?.evaluator;
};

const owner = new pg.Pool({ connectionString: OWNER_URL });
const ownerDb = drizzle({ client: owner, schema });
const metrics = new pg.Pool({ connectionString: METRICS_URL, max: 2 });
const app = new pg.Pool({ connectionString: APP_URL, max: 1 });

/** Failing shop: 12 answers, 2 errors (17 %), slow first words. */
let failing: TenantFixture;
/** Healthy shop: 12 fast answers, 80 % of its budget used. */
let healthy: TenantFixture;
/** Quiet shop: 3 answers, all errors: too few to alert on. */
let quiet: TenantFixture;

async function addAnswers(
  f: TenantFixture,
  answers: { status: 'complete' | 'error' | 'cancelled' | 'pending'; ttftMs?: number }[],
) {
  await runWithTenant(ownerDb, f.tenantId, (tx) =>
    tx.insert(schema.messages).values(
      answers.map((a) => ({
        id: newId('message'),
        tenantId: f.tenantId,
        conversationId: f.conversationId,
        role: 'assistant' as const,
        content: 'secret answer text',
        status: a.status,
        ttftMs: a.ttftMs ?? null,
        latencyMs: a.ttftMs ? a.ttftMs + 2000 : null,
        errorCode: a.status === 'error' ? 'model_error' : null,
        model: 'claude-haiku-5-5',
      })),
    ),
  );
}

beforeAll(async () => {
  failing = await createTenant(ownerDb);
  healthy = await createTenant(ownerDb);
  quiet = await createTenant(ownerDb);
  await addAnswers(failing, [
    ...Array.from({ length: 10 }, () => ({ status: 'complete' as const, ttftMs: 5000 })),
    { status: 'error' },
    { status: 'error' },
    { status: 'pending' },
  ]);
  await addAnswers(
    healthy,
    Array.from({ length: 12 }, (_, i) => ({ status: 'complete' as const, ttftMs: 800 + i * 10 })),
  );
  await addAnswers(quiet, [{ status: 'error' }, { status: 'error' }, { status: 'error' }]);
  // The fixture's usage and alert rows have a fixed date; each shop starts from none.
  for (const f of [failing, healthy, quiet]) {
    await runWithTenant(ownerDb, f.tenantId, async (tx) => {
      await tx.delete(schema.budgetAlerts).where(sql`true`);
      await tx.delete(schema.usageDaily).where(sql`true`);
    });
  }
  // This month's spend and the 80 % warning the API records (budget.ts).
  await runWithTenant(ownerDb, healthy.tenantId, async (tx) => {
    await tx.insert(schema.usageDaily).values({
      tenantId: healthy.tenantId,
      siteId: healthy.siteId,
      date: sql`(now() at time zone 'utc')::date`,
      answers: 12,
      costUsd: 8,
    });
    await tx.insert(schema.budgetAlerts).values({
      tenantId: healthy.tenantId,
      month: sql`date_trunc('month', now() at time zone 'utc')::date`,
      level: 80,
      spentUsd: 8,
      budgetUsd: 10,
    });
  });
});

afterAll(async () => {
  await Promise.all([owner.end(), metrics.end(), app.end()]);
});

const asMetrics = <T extends pg.QueryResultRow>(text: string) => metrics.query<T>(text);
const denied = expect.objectContaining({ code: PERMISSION_DENIED });

describe('metrics user', () => {
  it('sees every tenant through the views', async () => {
    const { rows } = await asMetrics<{ tenant_id: string; n: number }>(
      `select tenant_id, count(*)::int as n from metrics_answers group by tenant_id`,
    );
    const counts = Object.fromEntries(rows.map((r) => [r.tenant_id, r.n]));
    // Assistant answers that finished; the fixture's shopper message and pending answers are not.
    expect(counts[failing.tenantId]).toBe(12);
    expect(counts[healthy.tenantId]).toBe(12);
    expect(counts[quiet.tenantId]).toBe(3);
  });

  it('gets no text column from any view', async () => {
    const { rows } = await owner.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
       where table_schema = 'public' and table_name = any($1) order by table_name, ordinal_position`,
      [METRICS_VIEWS],
    );
    const columns = rows.map((r) => `${r.table_name}.${r.column_name}`);
    expect(columns).toEqual([
      'metrics_answers.tenant_id',
      'metrics_answers.created_at',
      'metrics_answers.status',
      'metrics_answers.model',
      'metrics_answers.ttft_ms',
      'metrics_answers.latency_ms',
      'metrics_answers.error_code',
      'metrics_budget.tenant_id',
      'metrics_budget.tenant_name',
      'metrics_budget.tenant_status',
      'metrics_budget.budget_usd',
      'metrics_budget.spent_usd',
      'metrics_budget.alert_level',
      'metrics_usage_daily.tenant_id',
      'metrics_usage_daily.site_id',
      'metrics_usage_daily.date',
      'metrics_usage_daily.conversations',
      'metrics_usage_daily.answers',
      'metrics_usage_daily.tokens_input',
      'metrics_usage_daily.tokens_cached',
      'metrics_usage_daily.tokens_output',
      'metrics_usage_daily.cost_usd',
    ]);
  });

  it.each([
    'messages',
    'conversations',
    'tool_calls',
    'products',
    'pages',
    'sites',
    'tenants',
    'usage_daily',
    'budget_alerts',
    'api_keys',
    'data_sources',
  ])('cannot read the %s table', async (table) => {
    await expect(asMetrics(`select * from ${table} limit 1`)).rejects.toEqual(denied);
  });

  it('cannot write through the views', async () => {
    await expect(
      asMetrics(`delete from metrics_answers where tenant_id = '${failing.tenantId}'`),
    ).rejects.toEqual(denied);
    await expect(
      asMetrics(
        `update metrics_budget set budget_usd = 1000 where tenant_id = '${healthy.tenantId}'`,
      ),
    ).rejects.toEqual(denied);
  });

  it('cannot take on the view owner, and the app user cannot read the views', async () => {
    await expect(asMetrics('set role chat_metrics_owner')).rejects.toEqual(denied);
    await expect(app.query('select * from metrics_answers limit 1')).rejects.toEqual(denied);
  });

  it('shows the budget used this month and the warning level the API recorded', async () => {
    const { rows } = await asMetrics<{ spent_usd: string; alert_level: number }>(
      `select spent_usd, alert_level from metrics_budget where tenant_id = '${healthy.tenantId}'`,
    );
    expect(rows).toEqual([{ spent_usd: '8.000000', alert_level: 80 }]);
  });
});

describe('alert rules', () => {
  const values = async (uid: string) => {
    const { rows } = await asMetrics<{ tenant_id: string; value: number }>(ruleSql(uid));
    return Object.fromEntries(rows.map((r) => [r.tenant_id, Number(r.value)]));
  };
  const fires = (uid: string, value: number | undefined) => {
    const e = threshold(uid);
    if (value === undefined || !e) return false;
    return e.type === 'gt' ? value > (e.params[0] ?? 0) : value >= (e.params[0] ?? 0);
  };

  it('has the three alerts of guide B-11 with their thresholds', () => {
    expect(rules.map((r) => r.uid).sort()).toEqual([
      'answer-error-rate',
      'tenant-budget-80',
      'ttft-p95',
    ]);
    expect(threshold('answer-error-rate')).toEqual({ type: 'gt', params: [0.05] });
    expect(threshold('ttft-p95')).toEqual({ type: 'gt', params: [4] });
    expect(threshold('tenant-budget-80')).toEqual({ type: 'gte', params: [80] });
  });

  it('error rate over 5 % fires for the failing shop only', async () => {
    const v = await values('answer-error-rate');
    expect(v[failing.tenantId]).toBeCloseTo(2 / 12);
    expect(fires('answer-error-rate', v[failing.tenantId])).toBe(true);
    expect(fires('answer-error-rate', v[healthy.tenantId])).toBe(false);
    // Three answers are too few to judge a shop by.
    expect(v[quiet.tenantId]).toBeUndefined();
  });

  it('p95 time to first token over 4 s fires for the slow shop only', async () => {
    const v = await values('ttft-p95');
    expect(v[failing.tenantId]).toBe(5);
    expect(fires('ttft-p95', v[failing.tenantId])).toBe(true);
    expect(v[healthy.tenantId]).toBeLessThan(1);
    expect(fires('ttft-p95', v[healthy.tenantId])).toBe(false);
  });

  it('80 % of the budget fires for the shop the API warned about', async () => {
    const v = await values('tenant-budget-80');
    expect(fires('tenant-budget-80', v[healthy.tenantId])).toBe(true);
    expect(v[failing.tenantId]).toBeUndefined();
  });

  it('ignores answers older than 15 minutes', async () => {
    await runWithTenant(ownerDb, quiet.tenantId, (tx) =>
      tx.insert(schema.messages).values(
        Array.from({ length: 20 }, () => ({
          id: newId('message'),
          tenantId: quiet.tenantId,
          conversationId: quiet.conversationId,
          role: 'assistant' as const,
          content: 'old',
          status: 'error' as const,
          createdAt: new Date(Date.now() - 60 * 60 * 1000),
        })),
      ),
    );
    expect((await values('answer-error-rate'))[quiet.tenantId]).toBeUndefined();
  });
});

describe('dashboard queries', () => {
  const DASHBOARD = new URL('../../../infra/grafana/dashboards/eshop-chat.json', import.meta.url);
  const dashboard = JSON.parse(readFileSync(DASHBOARD, 'utf8')) as {
    panels: { title: string; targets: { rawSql: string }[] }[];
  };
  /** Grafana's macros, as the PostgreSQL data source expands them, for the last 24 hours. */
  const expand = (query: string, tenants: string[]) =>
    query
      .replaceAll(/\$__timeFilter\((\w+)\)/g, "$1 BETWEEN now() - interval '24 hours' AND now()")
      .replaceAll(/\$__timeGroupAlias\((\w+), '1h'\)/g, 'date_trunc(\'hour\', $1) AS "time"')
      .replaceAll('$__timeFrom()', `'${new Date(Date.now() - 86_400_000).toISOString()}'`)
      .replaceAll('$__timeTo()', `'${new Date().toISOString()}'`)
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Grafana's variable syntax, not ours
      .replaceAll('${tenant:sqlstring}', tenants.map((t) => `'${t}'`).join(','))
      .replaceAll('$default_budget_usd', '10');
  const queries = dashboard.panels.flatMap((p) =>
    p.targets.map((t, i) => ({ name: `${p.title} ${i}`, rawSql: t.rawSql })),
  );

  it('has a panel for every figure of guide B-11', () => {
    const titles = dashboard.panels.map((p) => p.title);
    for (const figure of ['Answers', 'Cost', 'Error rate', 'first token p95', 'Cache hit rate']) {
      expect(titles.some((t) => t.includes(figure))).toBe(true);
    }
    expect(JSON.stringify(dashboard)).toContain('Budget used');
  });

  it.each(queries)('runs "$name" as the metrics user, with macros expanded', async ({ rawSql }) => {
    expect(rawSql).not.toMatch(/\bfrom\s+(messages|usage_daily|tenants|budget_alerts)\b/i);
    const { rows } = await asMetrics(expand(rawSql, [failing.tenantId, healthy.tenantId]));
    expect(Array.isArray(rows)).toBe(true);
  });

  it('shows each shop with its figures in the per-shop table', async () => {
    const table = queries.find((q) => q.name.startsWith('Per shop'));
    const { rows } = await asMetrics<Record<string, unknown>>(
      expand(table?.rawSql ?? '', [failing.tenantId, healthy.tenantId]),
    );
    const byTenant = Object.fromEntries(rows.map((r) => [r.Tenant, r]));
    expect(byTenant[failing.tenantId]).toMatchObject({ Answers: '12', 'TTFT p95': 5 });
    expect(Number(byTenant[failing.tenantId]?.['Error rate'])).toBeCloseTo(2 / 12);
    expect(Number(byTenant[healthy.tenantId]?.['Budget used'])).toBeCloseTo(0.8);
    expect(byTenant[quiet.tenantId]).toBeUndefined();
  });
});
