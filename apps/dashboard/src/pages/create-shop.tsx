import { useNavigate } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import { authClient } from '@/auth-client.ts';
import { Page, TextField } from '@/components/form.tsx';
import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Card, CardContent } from '@/components/ui/card.tsx';
import { useI18n } from '@/i18n.tsx';
import { meQuery, queryClient } from '@/queries.ts';

/** A URL-safe, unique slug; merchants never see it. */
const slugOf = (name: string) =>
  `${
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'shop'
  }-${crypto.randomUUID().slice(0, 8)}`;

export function CreateShopPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const { error } = await authClient.organization.create({
      name: name.trim(),
      slug: slugOf(name),
    });
    setBusy(false);
    if (error) return setError(true);
    await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
    await navigate({ to: '/onboarding' });
  }

  return (
    <Page title={t.shop.createTitle}>
      <Card>
        <CardContent>
          <form className="grid max-w-md gap-4" onSubmit={submit}>
            <p>{t.shop.createIntro}</p>
            <TextField label={t.shop.name} value={name} onChange={setName} required />
            {error && (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{t.error}</AlertDescription>
              </Alert>
            )}
            <Button type="submit" disabled={busy || !name.trim()}>
              {t.shop.create}
            </Button>
          </form>
        </CardContent>
      </Card>
    </Page>
  );
}
