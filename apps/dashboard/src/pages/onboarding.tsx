import { SiteDetailSchema } from '@eshop-chat/contracts';
import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import { api } from '@/api.ts';
import { ErrorNote, LinesField, Page, TextField } from '@/components/form.tsx';
import { AddSourceForm, InstallBox, LocaleChoice, SourceList } from '@/components/site-parts.tsx';
import { Button } from '@/components/ui/button.tsx';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card.tsx';
import { useI18n } from '@/i18n.tsx';
import { queryClient, sitesQuery } from '@/queries.ts';

const STEPS = 3;

/** Sign-up to a working widget without help (B-12 "Done when"): website, data, script tag. */
export function OnboardingPage() {
  const { t, locale } = useI18n();
  const [step, setStep] = useState(1);
  const [origin, setOrigin] = useState('');
  const [more, setMore] = useState<string[]>([]);
  const [shopLocale, setShopLocale] = useState<string>(locale);
  const create = useMutation({
    mutationFn: () =>
      api('/sites', SiteDetailSchema, {
        method: 'POST',
        body: { allowedOrigins: [origin.trim(), ...more], defaultLocale: shopLocale },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: sitesQuery.queryKey });
      setStep(2);
    },
  });
  const site = create.data;

  function submitSite(event: FormEvent) {
    event.preventDefault();
    create.mutate();
  }

  return (
    <Page title={t.onboarding.title}>
      <p className="text-muted-foreground text-sm">
        {t.onboarding.step(Math.min(step, STEPS), STEPS)}
      </p>
      {step === 1 && (
        <Card>
          <CardHeader>
            <CardTitle>{t.onboarding.siteTitle}</CardTitle>
            <CardDescription>{t.onboarding.siteIntro}</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="grid max-w-lg gap-4" onSubmit={submitSite}>
              <TextField
                label={t.onboarding.origin}
                type="url"
                value={origin}
                onChange={setOrigin}
                required
                placeholder="https://"
              />
              <LinesField
                label={t.onboarding.moreOrigins}
                value={more}
                onChange={setMore}
                rows={2}
              />
              <LocaleChoice value={shopLocale} onChange={setShopLocale} />
              <ErrorNote error={create.error} />
              <div>
                <Button type="submit" disabled={create.isPending}>
                  {t.next}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}
      {step === 2 && site && (
        <Card>
          <CardHeader>
            <CardTitle>{t.onboarding.sourcesTitle}</CardTitle>
            <CardDescription>{t.onboarding.sourcesIntro}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <SourceList siteId={site.id} canEdit />
            <AddSourceForm siteId={site.id} defaultUrl={site.settings.shopUrl ?? ''} canEdit />
            <div>
              <Button onClick={() => setStep(3)}>{t.next}</Button>
            </div>
          </CardContent>
        </Card>
      )}
      {step === 3 && site && (
        <Card>
          <CardHeader>
            <CardTitle>{t.onboarding.installTitle}</CardTitle>
            <CardDescription>{t.onboarding.installIntro}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <InstallBox siteId={site.id} />
            <div className="flex gap-2">
              <Button onClick={() => setStep(4)}>{t.onboarding.done}</Button>
            </div>
          </CardContent>
        </Card>
      )}
      {step === 4 && site && (
        <Card>
          <CardHeader>
            <CardTitle>{t.onboarding.done}</CardTitle>
            <CardDescription>{t.onboarding.doneIntro}</CardDescription>
          </CardHeader>
          <CardContent className="flex gap-2">
            <Button asChild>
              <Link to="/sites/$siteId" params={{ siteId: site.id }}>
                {t.site.title}
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/conversations">{t.nav.conversations}</Link>
            </Button>
          </CardContent>
        </Card>
      )}
    </Page>
  );
}
