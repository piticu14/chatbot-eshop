import { RETENTION_DAY_CHOICES, ShopDeletionResponseSchema } from '@eshop-chat/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import { api } from '@/api.ts';
import { ErrorNote, Page, TextField } from '@/components/form.tsx';
import { Choice } from '@/components/site-parts.tsx';
import { Button } from '@/components/ui/button.tsx';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card.tsx';
import { formatDate, useI18n } from '@/i18n.tsx';
import { meQuery, queryClient } from '@/queries.ts';

/** Same as the database's grace period (ADR 0014); the API returns the exact date. */
const GRACE_DAYS = 14;
type Days = `${(typeof RETENTION_DAY_CHOICES)[number]}`;

export function ShopSettingsPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { data: me } = useQuery(meQuery);
  const org = me?.organization;
  const [days, setDays] = useState<Days>(String(org?.tenant.retentionDays ?? 180) as Days);
  const [confirmName, setConfirmName] = useState('');
  const canEdit = org?.role !== 'member';
  const retention = useMutation({
    mutationFn: () => api('/retention', null, { method: 'PUT', body: { days: Number(days) } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: meQuery.queryKey }),
  });
  const remove = useMutation({
    mutationFn: () =>
      api('/deletion', ShopDeletionResponseSchema, { method: 'POST', body: { confirmName } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      await navigate({ to: '/closed' });
    },
  });
  if (!org) return <Page title={t.settings.title}>{t.loading}</Page>;
  const options = RETENTION_DAY_CHOICES.map(String) as Days[];
  const names = Object.fromEntries(options.map((d) => [d, t.settings.days(Number(d))])) as Record<
    Days,
    string
  >;

  function submitDelete(event: FormEvent) {
    event.preventDefault();
    remove.mutate();
  }

  return (
    <Page title={t.settings.title}>
      <Card>
        <CardHeader>
          <CardTitle>{t.settings.retentionTitle}</CardTitle>
          <CardDescription>{t.settings.retentionIntro}</CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="grid max-w-sm gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              retention.mutate();
            }}
          >
            <Choice
              label={t.settings.retentionTitle}
              value={days}
              options={options}
              names={names}
              onChange={setDays}
              disabled={!canEdit}
            />
            <ErrorNote error={retention.error} />
            <div className="flex items-center gap-3">
              <Button type="submit" disabled={!canEdit || retention.isPending}>
                {t.save}
              </Button>
              {retention.isSuccess && <span role="status">{t.saved}</span>}
            </div>
          </form>
        </CardContent>
      </Card>
      <Card className="border-destructive/50">
        <CardHeader>
          <CardTitle>{t.settings.deleteTitle}</CardTitle>
          <CardDescription>{t.settings.deleteIntro(GRACE_DAYS)}</CardDescription>
        </CardHeader>
        <CardContent>
          {org.role === 'owner' ? (
            <form className="grid max-w-md gap-4" onSubmit={submitDelete}>
              <TextField
                label={t.settings.deleteType(org.name)}
                value={confirmName}
                onChange={setConfirmName}
                required
              />
              <ErrorNote error={remove.error} />
              <div>
                <Button
                  type="submit"
                  variant="destructive"
                  disabled={remove.isPending || confirmName.trim() !== org.name.trim()}
                >
                  {t.settings.deleteButton}
                </Button>
              </div>
            </form>
          ) : (
            <p className="text-muted-foreground text-sm">{t.settings.ownerOnly}</p>
          )}
        </CardContent>
      </Card>
    </Page>
  );
}

/** A shop in its grace period: only the date and, for the owner, the undo. */
export function ClosedShopPage() {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const { data: me } = useQuery(meQuery);
  const org = me?.organization;
  const cancel = useMutation({
    mutationFn: () => api('/deletion', null, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      await navigate({ to: '/' });
    },
  });
  const deleteAfter = org?.tenant.deleteAfter;
  return (
    <Page title={t.settings.closedTitle}>
      <Card>
        <CardContent className="grid gap-4">
          <p>
            {deleteAfter
              ? t.settings.closedIntro(formatDate(deleteAfter, locale))
              : t.settings.closedOther}
          </p>
          {org?.role === 'owner' && deleteAfter ? (
            <div>
              <Button onClick={() => cancel.mutate()} disabled={cancel.isPending}>
                {t.settings.cancel}
              </Button>
            </div>
          ) : (
            deleteAfter && <p className="text-muted-foreground text-sm">{t.settings.closedOther}</p>
          )}
          <ErrorNote error={cancel.error} />
        </CardContent>
      </Card>
    </Page>
  );
}
