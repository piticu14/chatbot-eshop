import { setTimeout as sleep } from 'node:timers/promises';
import type { AnswerModel, AnswerReport } from '@eshop-chat/agent';
import { schema } from '@eshop-chat/db';
import { createTestShop } from '@eshop-chat/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Api, errorCode, ORIGIN, readEvents, startApi, urls } from './harness.ts';

/**
 * B-08 budget against the real Postgres: usage is added to `usage_daily` with each answer, the
 * month's spend plus the running answers' reservations never pass the budget, and the alerts are
 * written once. The model is a stand-in that reports a set cost; nothing paid is called.
 */
let api: Api;
beforeAll(async () => {
  api = await startApi({ ANSWER_MAX_COST_USD: 0.05 });
});
afterAll(() => api?.close());

function costing(costUsd: number, delayMs = 1): AnswerModel {
  return {
    name: 'costing',
    async *stream({ onReport, signal }) {
      await sleep(delayMs, undefined, { signal });
      yield { type: 'text', text: 'Odpověď.' };
      const report: AnswerReport = {
        model: 'claude-haiku-5-5',
        route: [],
        usage: { inputTokens: 1000, cacheReadTokens: 500, cacheWriteTokens: 0, outputTokens: 100 },
        costUsd,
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
    },
  };
}

async function newShop(monthlyBudgetUsd: number) {
  const shop = await createTestShop(urls.owner, { allowedOrigins: [ORIGIN], monthlyBudgetUsd });
  return { shop, token: await api.session(shop.siteKey) };
}

const ask = (token: string) => api.post('/v1/chat/messages', { text: 'Ahoj' }, { token });

const read = <T>(tenantId: string, table: Parameters<typeof selectAll>[1]) =>
  selectAll(tenantId, table) as Promise<T[]>;
function selectAll(
  tenantId: string,
  table: typeof schema.usageDaily | typeof schema.budgetAlerts | typeof schema.messages,
) {
  return api.database.withTenant(tenantId, (tx) => tx.select().from(table));
}

describe('usage and budget', () => {
  it('adds every answer to usage_daily, with its tokens and cost', async () => {
    api.useModel(costing(0.002));
    const { shop, token } = await newShop(10);
    const first = await readEvents(await ask(token));
    const conversationId = (first[0] as { messageMetadata: { conversationId: string } })
      .messageMetadata.conversationId;
    await readEvents(
      await api.post('/v1/chat/messages', { text: 'A dál?', conversationId }, { token }),
    );
    const usage = await read<typeof schema.usageDaily.$inferSelect>(
      shop.tenantId,
      schema.usageDaily,
    );
    expect(usage).toEqual([
      expect.objectContaining({
        siteId: shop.siteId,
        conversations: 1,
        answers: 2,
        tokensInput: 2000,
        tokensCached: 1000,
        tokensOutput: 200,
        costUsd: 0.004,
      }),
    ]);
  });

  it('refuses an answer that would pass the budget, and records the 100 % alert once', async () => {
    api.useModel(costing(0.03));
    // $0.10: after two answers ($0.06), the next needs $0.06 + its $0.05 ceiling > $0.10.
    const { shop, token } = await newShop(0.1);
    for (const _ of [1, 2]) expect((await ask(token)).status).toBe(200);
    const refused = await ask(token);
    expect(refused.status).toBe(503);
    expect(await errorCode(refused)).toBe('budget_exhausted');
    expect((await ask(token)).status).toBe(503);

    const alerts = await read<typeof schema.budgetAlerts.$inferSelect>(
      shop.tenantId,
      schema.budgetAlerts,
    );
    expect(alerts.map((a) => a.level).sort()).toEqual([100]);
    expect(alerts[0]).toMatchObject({ spentUsd: 0.06, budgetUsd: 0.1, sentAt: null });
    // Nothing of the refused questions is stored.
    const stored = await read<{ role: string }>(shop.tenantId, schema.messages);
    expect(stored).toHaveLength(4);
  });

  it('records the 80 % warning once, when the month crosses it', async () => {
    api.useModel(costing(0.45));
    const { shop, token } = await newShop(1);
    await readEvents(await ask(token)); // $0.45
    expect(await read(shop.tenantId, schema.budgetAlerts)).toEqual([]);
    await readEvents(await ask(token)); // $0.90: crosses 80 %
    await readEvents(await ask(token)); // $0.90 + the $0.05 ceiling fits; the spend is now $1.35
    const alerts = await read<typeof schema.budgetAlerts.$inferSelect>(
      shop.tenantId,
      schema.budgetAlerts,
    );
    expect(alerts.filter((a) => a.level === 80)).toHaveLength(1);
    expect(alerts.find((a) => a.level === 80)?.spentUsd).toBeCloseTo(0.9);
  });

  it('reserves a ceiling for running answers, so parallel questions cannot overrun', async () => {
    // Each answer really costs the full ceiling and runs long enough to overlap all the others.
    api.useModel(costing(0.05, 300));
    const { shop } = await newShop(0.2);
    const tokens = await Promise.all(Array.from({ length: 10 }, () => api.session(shop.siteKey)));
    const responses = await Promise.all(tokens.map(ask));
    const ok = responses.filter((r) => r.status === 200);
    expect(ok).toHaveLength(4);
    await Promise.all(ok.map(readEvents));
    for (const r of responses.filter((r) => r.status !== 200)) {
      expect(await errorCode(r)).toBe('budget_exhausted');
    }
    const [usage] = await read<typeof schema.usageDaily.$inferSelect>(
      shop.tenantId,
      schema.usageDaily,
    );
    expect(usage?.costUsd).toBeCloseTo(0.2);
  });

  it('fills the budget exactly, without floating-point rounding refusing the last answer', async () => {
    api.useModel(costing(0.05));
    // $0.10 spent + $0.05 ceiling = $0.15 is exactly the budget, though 0.1 + 0.05 > 0.15 in floats.
    const { token } = await newShop(0.15);
    for (const _ of [1, 2, 3]) {
      const response = await ask(token);
      expect(response.status).toBe(200);
      await response.text();
    }
    expect((await ask(token)).status).toBe(503);
  });

  it("does not count another shop's spend", async () => {
    api.useModel(costing(0.03));
    const spender = await newShop(0.1);
    for (const _ of [1, 2]) await readEvents(await ask(spender.token));
    const fresh = await newShop(0.1);
    expect((await ask(fresh.token)).status).toBe(200);
  });
});
