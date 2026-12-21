import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Page } from '@/components/form.tsx';
import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card.tsx';
import { formatUsd, useI18n } from '@/i18n.tsx';
import { meQuery, sitesQuery, usageQuery } from '@/queries.ts';
import { UsageBar } from './usage.tsx';

export function OverviewPage() {
  const { t, locale } = useI18n();
  const { data: me } = useQuery(meQuery);
  const { data: sites } = useQuery(sitesQuery);
  const { data: usage } = useQuery(usageQuery);
  const org = me?.organization;
  return (
    <Page title={org?.name ?? t.nav.overview}>
      {org?.tenant.status === 'suspended' && (
        <Alert variant="destructive">
          <AlertDescription>{t.shop.suspended}</AlertDescription>
        </Alert>
      )}
      {org?.tenant.plan === 'trial' && (
        <Alert>
          <AlertDescription>
            {t.shop.trial(formatUsd(org.tenant.monthlyBudgetUsd, locale))}
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle>{t.usage.month}</CardTitle>
        </CardHeader>
        <CardContent>{usage && <UsageBar month={usage.month} />}</CardContent>
      </Card>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>{t.site.sites}</CardTitle>
          {org?.role !== 'member' && (
            <Button asChild size="sm" variant="outline">
              <Link to="/onboarding">{t.site.addSite}</Link>
            </Button>
          )}
        </CardHeader>
        <CardContent>
          <ul className="grid gap-2">
            {sites?.sites.map((site) => (
              <li key={site.id}>
                <Link to="/sites/$siteId" params={{ siteId: site.id }} className="underline">
                  {site.allowedOrigins[0] ?? site.siteKey}
                </Link>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </Page>
  );
}
