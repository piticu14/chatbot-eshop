import { MerchantLocaleSchema } from '@eshop-chat/contracts';
import { and, type Database, eq, schema, sql } from '@eshop-chat/db';
import type { AuthDatabase } from '@eshop-chat/db/auth';
import { emailText, type Mailer } from '@eshop-chat/mail';
import { log, logError } from './log.ts';

const { budgetAlerts, tenants } = schema;

export interface BudgetMailDeps {
  database: Pick<Database, 'listUnsentBudgetAlerts' | 'withTenant'>;
  authDatabase: Pick<AuthDatabase, 'organizationContacts'>;
  mailer: Mailer;
  /** The dashboard, linked from the e-mail. */
  dashboardUrl: string;
}

export interface BudgetMailSummary {
  sent: number;
  /** Marked done without an e-mail: operator tenants, or warnings from an earlier month. */
  skipped: number;
  failed: number;
}

/**
 * The budget warning outbox (B-08 records, B-12 sends): e-mails the shop's owners and admins at 80 %
 * and 100 % of the month's budget, then sets `sent_at`. A failed e-mail stays unsent and is tried
 * again on the next scan. The operator's alert goes to Slack through Grafana (B-11).
 */
export async function sendBudgetAlerts(
  deps: BudgetMailDeps,
  limit = 50,
): Promise<BudgetMailSummary> {
  const summary: BudgetMailSummary = { sent: 0, skipped: 0, failed: 0 };
  for (const alert of await deps.database.listUnsentBudgetAlerts(limit)) {
    const key = and(
      eq(budgetAlerts.tenantId, alert.tenantId),
      eq(budgetAlerts.month, alert.month),
      eq(budgetAlerts.level, alert.level),
    );
    const markSent = () =>
      deps.database.withTenant(alert.tenantId, (tx) =>
        tx.update(budgetAlerts).set({ sentAt: new Date() }).where(key),
      );
    try {
      const found = await deps.database.withTenant(alert.tenantId, async (tx) => {
        const [row] = await tx
          .select({
            spentUsd: budgetAlerts.spentUsd,
            budgetUsd: budgetAlerts.budgetUsd,
            shop: tenants.name,
            organizationId: tenants.organizationId,
            current: sql<boolean>`${budgetAlerts.month} = date_trunc('month', now() at time zone 'utc')::date`,
          })
          .from(budgetAlerts)
          .innerJoin(tenants, eq(tenants.id, budgetAlerts.tenantId))
          .where(key);
        return row;
      });
      if (!found) continue;
      // Old news helps nobody: a warning from a past month (for example from before B-12) is dropped.
      if (!found.organizationId || !found.current) {
        await markSent();
        summary.skipped++;
        continue;
      }
      const contacts = await deps.authDatabase.organizationContacts(found.organizationId);
      for (const contact of contacts) {
        const locale = MerchantLocaleSchema.catch('cs').parse(contact.locale);
        await deps.mailer.send({
          to: contact.email,
          ...emailText(
            {
              kind: 'budget',
              level: alert.level === 100 ? 100 : 80,
              shop: found.shop,
              spentUsd: found.spentUsd,
              budgetUsd: found.budgetUsd,
              url: `${new URL(deps.dashboardUrl).origin}/usage`,
            },
            locale,
          ),
        });
      }
      await markSent();
      summary.sent++;
      log.info('budget e-mail sent', {
        tenantId: alert.tenantId,
        level: alert.level,
        recipients: contacts.length,
      });
    } catch (error) {
      summary.failed++;
      logError('Budget e-mail not sent', error, { tenantId: alert.tenantId, level: alert.level });
    }
  }
  return summary;
}
