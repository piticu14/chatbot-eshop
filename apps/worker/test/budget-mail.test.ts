import { connectDatabase, type Database, eq, schema } from '@eshop-chat/db';
import { type AuthDatabase, connectAuthDatabase } from '@eshop-chat/db/auth';
import { createTestShop, testDatabaseUrls } from '@eshop-chat/db/testing';
import { createMemoryMailer } from '@eshop-chat/mail/testing';
import { captureLogs } from '@eshop-chat/observability/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sendBudgetAlerts } from '../src/budget-mail.ts';

/** Budget e-mails to merchants (B-12): the worker sends the outbox the API's budget check fills. */
const urls = testDatabaseUrls('worker');
const logs = captureLogs();
let database: Database;
let authDatabase: AuthDatabase;
let mailer: ReturnType<typeof createMemoryMailer>;
const id = () => crypto.randomUUID().slice(0, 12);

beforeAll(async () => {
  database = await connectDatabase({ url: urls.app });
  authDatabase = await connectAuthDatabase({ url: urls.auth });
});
afterAll(async () => {
  await database?.close();
  await authDatabase?.close();
});
beforeEach(async () => {
  mailer = createMemoryMailer();
  // Other tests' warnings must not be sent from here.
  for (const alert of await database.listUnsentBudgetAlerts(10_000)) {
    await database.withTenant(alert.tenantId, (tx) =>
      tx.update(schema.budgetAlerts).set({ sentAt: new Date() }),
    );
  }
});

const thisMonth = () => `${new Date().toISOString().slice(0, 7)}-01`;

async function merchantShop() {
  const { user, organization, member } = authDatabase.schema;
  const organizationId = `org_${id()}`;
  await authDatabase.db
    .insert(organization)
    .values({ id: organizationId, name: 'Kola', slug: organizationId, createdAt: new Date() });
  const people = [
    { role: 'owner', locale: 'cs', verified: true },
    { role: 'admin', locale: 'en', verified: true },
    { role: 'member', locale: 'cs', verified: true },
    { role: 'admin', locale: 'en', verified: false },
  ];
  for (const person of people) {
    const userId = `usr_${id()}`;
    await authDatabase.db.insert(user).values({
      id: userId,
      name: person.role,
      email: `${person.role}-${userId}@kola.example`,
      emailVerified: person.verified,
      locale: person.locale,
    });
    await authDatabase.db.insert(member).values({
      id: `mem_${userId}`,
      organizationId,
      userId,
      role: person.role,
      createdAt: new Date(),
    });
  }
  const tenantId = await database.syncMerchantTenant(organizationId, 'Kola Novák');
  return { tenantId };
}

async function addAlert(tenantId: string, level: 80 | 100, month = thisMonth()) {
  await database.withTenant(tenantId, (tx) =>
    tx.insert(schema.budgetAlerts).values({ tenantId, month, level, spentUsd: 1.62, budgetUsd: 2 }),
  );
}

const sentAt = async (tenantId: string) =>
  (
    await database.withTenant(tenantId, (tx) =>
      tx
        .select({ level: schema.budgetAlerts.level, sentAt: schema.budgetAlerts.sentAt })
        .from(schema.budgetAlerts)
        .where(eq(schema.budgetAlerts.tenantId, tenantId)),
    )
  ).map((r) => ({ level: r.level, sent: r.sentAt !== null }));

const deps = () => ({ database, authDatabase, mailer, dashboardUrl: 'https://dash.example/app' });

describe('sendBudgetAlerts', () => {
  it("e-mails the shop's verified owners and admins in their language, once", async () => {
    const { tenantId } = await merchantShop();
    await addAlert(tenantId, 80);
    expect(await sendBudgetAlerts(deps())).toEqual({ sent: 1, skipped: 0, failed: 0 });
    expect(mailer.sent.map((m) => m.to.split('-')[0]).sort()).toEqual(['admin', 'owner']);
    const owner = mailer.sent.find((m) => m.to.startsWith('owner'));
    const admin = mailer.sent.find((m) => m.to.startsWith('admin'));
    expect(owner?.subject).toBe('Kola Novák: vyčerpáno 80 % měsíčního rozpočtu');
    expect(admin?.subject).toBe('Kola Novák: 80% of the monthly budget used');
    expect(admin?.text).toContain('https://dash.example/usage');
    expect(await sentAt(tenantId)).toEqual([{ level: 80, sent: true }]);

    expect(await sendBudgetAlerts(deps())).toEqual({ sent: 0, skipped: 0, failed: 0 });
    expect(mailer.sent).toHaveLength(2);
  });

  it('sends the "used up" e-mail at 100 %', async () => {
    const { tenantId } = await merchantShop();
    await addAlert(tenantId, 100);
    await sendBudgetAlerts(deps());
    expect(mailer.sent.map((m) => m.subject)).toContain(
      'Kola Novák: budget used up, the assistant is paused',
    );
  });

  it('drops warnings of operator shops and past months without e-mail', async () => {
    const operator = await createTestShop(urls.owner, { allowedOrigins: [] });
    await addAlert(operator.tenantId, 80);
    const { tenantId } = await merchantShop();
    await addAlert(tenantId, 80, '2026-01-01');
    expect(await sendBudgetAlerts(deps())).toEqual({ sent: 0, skipped: 2, failed: 0 });
    expect(mailer.sent).toEqual([]);
    expect(await sentAt(operator.tenantId)).toEqual([{ level: 80, sent: true }]);
    expect(await sentAt(tenantId)).toEqual([{ level: 80, sent: true }]);
  });

  it('keeps a warning for the next scan when the e-mail fails, and logs no address', async () => {
    const { tenantId } = await merchantShop();
    await addAlert(tenantId, 80);
    mailer.fail = true;
    expect(await sendBudgetAlerts(deps())).toEqual({ sent: 0, skipped: 0, failed: 1 });
    expect(await sentAt(tenantId)).toEqual([{ level: 80, sent: false }]);
    expect(JSON.stringify(logs.entries)).not.toContain('@kola.example');
    mailer.fail = false;
    expect(await sendBudgetAlerts(deps())).toEqual({ sent: 1, skipped: 0, failed: 0 });
  });
});
