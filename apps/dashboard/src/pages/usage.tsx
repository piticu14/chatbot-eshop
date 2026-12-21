import type { UsageResponse } from '@eshop-chat/contracts';
import { useQuery } from '@tanstack/react-query';
import { Page } from '@/components/form.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table.tsx';
import { formatDate, formatUsd, useI18n } from '@/i18n.tsx';
import { usageQuery } from '@/queries.ts';

export function UsageBar({ month }: { month: UsageResponse['month'] }) {
  const { t, locale } = useI18n();
  const percent = month.budgetUsd > 0 ? Math.min(100, (month.spentUsd / month.budgetUsd) * 100) : 0;
  return (
    <div className="grid gap-2">
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        aria-label={t.usage.month}
        className="h-3 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={percent >= 80 ? 'h-full bg-destructive' : 'h-full bg-primary'}
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="text-sm">
        {t.usage.spent(formatUsd(month.spentUsd, locale), formatUsd(month.budgetUsd, locale))}
      </p>
    </div>
  );
}

export function UsagePage() {
  const { t, locale } = useI18n();
  const { data } = useQuery(usageQuery);
  return (
    <Page title={t.usage.title}>
      {!data ? (
        <p>{t.loading}</p>
      ) : (
        <>
          <UsageBar month={data.month} />
          {data.days.length === 0 ? (
            <p className="text-muted-foreground">{t.usage.none}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t.usage.date}</TableHead>
                  <TableHead>{t.usage.conversations}</TableHead>
                  <TableHead>{t.usage.answers}</TableHead>
                  <TableHead>{t.usage.cost}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.days.map((day) => (
                  <TableRow key={day.date}>
                    <TableCell>{formatDate(day.date, locale, false)}</TableCell>
                    <TableCell>{day.conversations}</TableCell>
                    <TableCell>{day.answers}</TableCell>
                    <TableCell>{formatUsd(day.costUsd, locale)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </>
      )}
    </Page>
  );
}
