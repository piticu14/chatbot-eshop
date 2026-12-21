import type { AnswerReport } from '@eshop-chat/agent';
import { schema, sql, type TenantTx } from '@eshop-chat/db';
import { log } from '@eshop-chat/observability';
import type { Redis } from 'ioredis';

/**
 * Per-tenant monthly budget (guide B-08, ADR 0009). The month's spend is the sum of `usage_daily`,
 * written in the same transaction as each answer. A new answer may start only if the spend plus a
 * ceiling for every answer still running plus its own ceiling stays within the budget, so parallel
 * answers cannot overrun it: the check and the pending row are serialised per tenant by a
 * transaction-level advisory lock (the app may not lock `tenants` rows, it can only read them).
 */

/** Pending answers younger than this hold a reservation. Longer than the answer timeout (45 s). */
export const RESERVATION_WINDOW_S = 60;
export const WARNING_PERCENT = 80;

const { budgetAlerts, usageDaily } = schema;

/** The first day of the current month and today, both UTC, as Postgres computes them. */
const MONTH_START = sql`date_trunc('month', now() at time zone 'utc')::date`;
const TODAY = sql`(now() at time zone 'utc')::date`;

export interface BudgetCheck {
  allowed: boolean;
  spentUsd: number;
  reservedUsd: number;
}

/**
 * Takes the tenant's budget lock for the rest of the transaction and checks whether one more answer
 * fits. When it does not, records the 100 % alert (once a month). Call before inserting the answer.
 */
export async function checkBudget(
  tx: TenantTx,
  tenantId: string,
  budgetUsd: number,
  ceilingUsd: number,
): Promise<BudgetCheck> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`budget:${tenantId}`}, 0))`);
  // One statement, so both numbers come from one snapshot: with two, an answer that finishes in
  // between would be neither spent nor pending, and one answer too many could start.
  const [row] = await tx
    .execute<{ spent: string | null; pending: number }>(
      sql`select
            (select sum(cost_usd) from usage_daily where date >= ${MONTH_START}) as spent,
            (select count(*)::int from messages
              where status = 'pending' and role = 'assistant'
                and created_at > now() - make_interval(secs => ${RESERVATION_WINDOW_S})) as pending`,
    )
    .then((r) => r.rows);
  const spentUsd = Number(row?.spent ?? 0);
  const pending = row?.pending ?? 0;
  const reservedUsd = pending * ceilingUsd;
  // In whole micro-dollars: 0.1 + 0.05 + 0.05 is more than 0.2 in floating point.
  const micro = (usd: number) => Math.round(usd * 1e6);
  const allowed = micro(spentUsd) + micro(reservedUsd) + micro(ceilingUsd) <= micro(budgetUsd);
  if (!allowed) await recordAlert(tx, tenantId, 100, spentUsd, budgetUsd);
  return { allowed, spentUsd, reservedUsd };
}

/** Adds one answer to today's usage row and records the 80 % warning when the month crosses it. */
export async function recordUsage(
  tx: TenantTx,
  input: {
    tenantId: string;
    siteId: string;
    newConversation: boolean;
    report: AnswerReport | undefined;
    budgetUsd: number;
  },
): Promise<void> {
  const { report } = input;
  const row = {
    conversations: input.newConversation ? 1 : 0,
    answers: 1,
    tokensInput: report?.usage.inputTokens ?? 0,
    tokensCached: report?.usage.cacheReadTokens ?? 0,
    tokensOutput: report?.usage.outputTokens ?? 0,
    costUsd: Number((report?.costUsd ?? 0).toFixed(6)),
  };
  const add = (column: keyof typeof row) =>
    sql`${usageDaily[column]} + ${sql.raw(`excluded.${usageDaily[column].name}`)}`;
  await tx
    .insert(usageDaily)
    .values({ tenantId: input.tenantId, siteId: input.siteId, date: sql`${TODAY}`, ...row })
    .onConflictDoUpdate({
      target: [usageDaily.tenantId, usageDaily.siteId, usageDaily.date],
      set: {
        conversations: add('conversations'),
        answers: add('answers'),
        tokensInput: add('tokensInput'),
        tokensCached: add('tokensCached'),
        tokensOutput: add('tokensOutput'),
        costUsd: add('costUsd'),
      },
    });
  if (row.costUsd === 0) return;
  const spentUsd = await monthSpend(tx);
  if (spentUsd >= (input.budgetUsd * WARNING_PERCENT) / 100) {
    await recordAlert(tx, input.tenantId, WARNING_PERCENT, spentUsd, input.budgetUsd);
  }
}

async function monthSpend(tx: TenantTx): Promise<number> {
  const [row] = await tx
    .select({ usd: sql<string | null>`sum(${usageDaily.costUsd})` })
    .from(usageDaily)
    .where(sql`${usageDaily.date} >= ${MONTH_START}`);
  return Number(row?.usd ?? 0);
}

/** Writes the outbox row once per tenant, month and level; logs only the first time. */
async function recordAlert(
  tx: TenantTx,
  tenantId: string,
  level: 80 | 100,
  spentUsd: number,
  budgetUsd: number,
): Promise<void> {
  const inserted = await tx
    .insert(budgetAlerts)
    .values({
      tenantId,
      month: sql`${MONTH_START}`,
      level,
      spentUsd: Number(spentUsd.toFixed(6)),
      budgetUsd,
    })
    .onConflictDoNothing()
    .returning({ level: budgetAlerts.level });
  if (inserted.length > 0) {
    log.warn('Budget level reached', {
      tenantId,
      level,
      spentUsd: Number(spentUsd.toFixed(2)),
      budgetUsd: Number(budgetUsd.toFixed(2)),
    });
  }
}

/**
 * Spend of all shops per UTC day, for GLOBAL_DAILY_COST_LIMIT_USD. Postgres cannot sum across shops
 * for the app (RLS), so the API keeps the day's total in Redis. It stops new answers once reached;
 * the hard cap on the account is still the Anthropic spend limit (D-12).
 */
export interface GlobalSpend {
  add(usd: number): Promise<void>;
  today(): Promise<number>;
}

export function createGlobalSpend(redis: Redis, prefix = 'spend'): GlobalSpend {
  const key = () => `${prefix}:global:${new Date().toISOString().slice(0, 10)}`;
  return {
    async add(usd) {
      if (usd <= 0) return;
      const k = key();
      await redis
        .multi()
        .incrbyfloat(k, usd)
        .expire(k, 2 * 24 * 3600)
        .exec();
    },
    async today() {
      return Number((await redis.get(key())) ?? 0);
    },
  };
}
