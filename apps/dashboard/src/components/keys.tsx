import { SecretResponseSchema, type SiteDetail, SiteDetailSchema } from '@eshop-chat/contracts';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/api.ts';
import { CopyBox, ErrorNote, TextField } from '@/components/form.tsx';
import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Separator } from '@/components/ui/separator.tsx';
import { useI18n } from '@/i18n.tsx';
import { queryClient, siteQuery } from '@/queries.ts';

function ShownOnce({ label, secret }: { label: string; secret: string }) {
  const { t } = useI18n();
  return (
    <div className="grid gap-2">
      <Alert role="status">
        <AlertDescription>{t.keys.shownOnce}</AlertDescription>
      </Alert>
      <CopyBox label={label} value={secret} />
    </div>
  );
}

export function KeysPanel({ site, canEdit }: { site: SiteDetail; canEdit: boolean }) {
  const { t } = useI18n();
  const refresh = () => queryClient.invalidateQueries({ queryKey: siteQuery(site.id).queryKey });
  const secret = useMutation({
    mutationFn: (replace: boolean) =>
      api(`/sites/${site.id}/site-secret`, SecretResponseSchema, {
        method: 'POST',
        body: { replace },
      }),
    onSuccess: refresh,
  });
  const apiKey = useMutation({
    mutationFn: () =>
      api(`/sites/${site.id}/api-keys`, SecretResponseSchema, { method: 'POST', body: {} }),
  });
  const [lookupUrl, setLookupUrl] = useState(site.orderLookupUrl ?? '');
  const lookup = useMutation({
    mutationFn: (url: string | null) =>
      api(`/sites/${site.id}/order-lookup`, SiteDetailSchema, { method: 'PUT', body: { url } }),
    onSuccess: (saved) => queryClient.setQueryData(siteQuery(site.id).queryKey, saved),
  });

  return (
    <div className="grid gap-6">
      <section className="grid gap-3">
        <h3 className="font-medium">{t.keys.secretTitle}</h3>
        <p className="text-muted-foreground text-sm">{t.keys.secretIntro}</p>
        {site.hasSiteSecret && !secret.data && <p>{t.keys.secretExists}</p>}
        {secret.data && <ShownOnce label={t.keys.secretTitle} secret={secret.data.secret} />}
        <div>
          <Button
            variant={site.hasSiteSecret ? 'outline' : 'default'}
            disabled={!canEdit || secret.isPending}
            onClick={() => secret.mutate(site.hasSiteSecret)}
          >
            {site.hasSiteSecret ? t.keys.secretReplace : t.keys.secretCreate}
          </Button>
        </div>
        <ErrorNote error={secret.error} />
      </section>
      <Separator />
      <section className="grid gap-3">
        <h3 className="font-medium">{t.keys.ordersTitle}</h3>
        <p className="text-muted-foreground text-sm">{t.keys.ordersIntro}</p>
        {!site.hasSiteSecret && <p className="text-sm">{t.keys.ordersNeedsSecret}</p>}
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            lookup.mutate(lookupUrl.trim() || null);
          }}
        >
          <TextField
            label={t.keys.ordersUrl}
            type="url"
            value={lookupUrl}
            onChange={setLookupUrl}
            disabled={!canEdit || !site.hasSiteSecret}
            placeholder="https://"
          />
          <div className="flex gap-2">
            <Button type="submit" disabled={!canEdit || !site.hasSiteSecret || lookup.isPending}>
              {t.save}
            </Button>
            {site.orderLookupUrl && (
              <Button
                type="button"
                variant="outline"
                disabled={!canEdit}
                onClick={() => {
                  setLookupUrl('');
                  lookup.mutate(null);
                }}
              >
                {t.keys.ordersOff}
              </Button>
            )}
          </div>
          {lookup.isSuccess && <span role="status">{t.saved}</span>}
          <ErrorNote error={lookup.error} />
        </form>
      </section>
      <Separator />
      <section className="grid gap-3">
        <h3 className="font-medium">{t.keys.apiTitle}</h3>
        <p className="text-muted-foreground text-sm">{t.keys.apiIntro}</p>
        {apiKey.data && <ShownOnce label={t.keys.apiTitle} secret={apiKey.data.secret} />}
        <div>
          <Button
            variant="outline"
            disabled={!canEdit || apiKey.isPending}
            onClick={() => apiKey.mutate()}
          >
            {t.keys.apiCreate}
          </Button>
        </div>
        <ErrorNote error={apiKey.error} />
      </section>
    </div>
  );
}
