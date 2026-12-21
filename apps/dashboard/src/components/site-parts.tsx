import {
  type CreateSourceRequest,
  type DataSource,
  SHOP_LOCALES,
  type SiteDetail,
  SiteDetailSchema,
} from '@eshop-chat/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api } from '@/api.ts';
import { CopyBox, ErrorNote, Field, LinesField, TextField } from '@/components/form.tsx';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table.tsx';
import { formatDate, useI18n } from '@/i18n.tsx';
import { embedQuery, queryClient, sourcesQuery } from '@/queries.ts';

export function Choice<T extends string>(props: {
  label: string;
  value: T;
  options: readonly T[];
  names: Record<T, string>;
  onChange: (value: T) => void;
  disabled?: boolean | undefined;
}) {
  return (
    <Field label={props.label}>
      {(id) => (
        <Select
          value={props.value}
          onValueChange={(v) => props.onChange(v as T)}
          disabled={props.disabled}
        >
          <SelectTrigger id={id} className="w-full" aria-label={props.label}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {props.options.map((o) => (
              <SelectItem key={o} value={o}>
                {props.names[o]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </Field>
  );
}

export function LocaleChoice(props: {
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean | undefined;
}) {
  const { t } = useI18n();
  return (
    <Choice
      label={t.onboarding.shopLanguage}
      value={props.value as (typeof SHOP_LOCALES)[number]}
      options={SHOP_LOCALES}
      names={t.locales}
      onChange={props.onChange}
      disabled={props.disabled}
    />
  );
}

/** The script tag and the CSP sources the shop must allow. */
export function InstallBox({ siteId }: { siteId: string }) {
  const { t } = useI18n();
  const { data } = useQuery(embedQuery(siteId));
  if (!data) return <p>{t.loading}</p>;
  const csp = [
    `script-src ${data.csp.scriptSrc.join(' ')}`,
    `connect-src ${data.csp.connectSrc.join(' ')}`,
    `img-src ${data.csp.imgSrc.join(' ')}`,
    ...(data.csp.frameSrc.length ? [`frame-src ${data.csp.frameSrc.join(' ')}`] : []),
  ].join('; ');
  return (
    <div className="grid gap-4">
      <CopyBox label={t.site.scriptTag} value={data.scriptTag} />
      <CopyBox label={t.site.csp} value={csp} />
    </div>
  );
}

const FEED_FORMATS = ['heureka', 'zbozi', 'google-xml', 'google-tsv', 'json'] as const;
const SCHEDULES = ['1h', '6h', '1d'] as const;
/** Common addresses of Czech shops' policy pages. */
const DEFAULT_PAGES = [
  '/doprava*',
  '/platba*',
  '/obchodni-podminky*',
  '/reklamace*',
  '/vraceni*',
  '/kontakt*',
  '/faq*',
];

export function AddSourceForm({
  siteId,
  defaultUrl,
  canEdit,
  onAdded,
}: {
  siteId: string;
  defaultUrl: string;
  canEdit: boolean;
  onAdded?: () => void;
}) {
  const { t } = useI18n();
  const [kind, setKind] = useState<'feed' | 'crawler'>('feed');
  const [url, setUrl] = useState('');
  const [format, setFormat] = useState<(typeof FEED_FORMATS)[number]>('heureka');
  const [siteUrl, setSiteUrl] = useState(defaultUrl);
  const [include, setInclude] = useState(DEFAULT_PAGES);
  const [schedule, setSchedule] = useState<(typeof SCHEDULES)[number]>('6h');
  const add = useMutation({
    mutationFn: (body: CreateSourceRequest) =>
      api(`/sites/${siteId}/sources`, null, { method: 'POST', body }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: sourcesQuery(siteId).queryKey });
      setUrl('');
      onAdded?.();
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    add.mutate(
      kind === 'feed'
        ? { connectorId: 'feed', config: { url: url.trim(), format }, schedule }
        : { connectorId: 'crawler', config: { siteUrl: siteUrl.trim(), include }, schedule: '1d' },
    );
  }

  return (
    <form className="grid gap-4 rounded-lg border p-4" onSubmit={submit}>
      <Choice
        label={t.sources.add}
        value={kind}
        options={['feed', 'crawler'] as const}
        names={{ feed: t.sources.feed, crawler: t.sources.crawler }}
        onChange={setKind}
        disabled={!canEdit}
      />
      {kind === 'feed' ? (
        <>
          <TextField
            label={t.sources.feedUrl}
            type="url"
            value={url}
            onChange={setUrl}
            required
            disabled={!canEdit}
            placeholder="https://"
          />
          <Choice
            label={t.sources.format}
            value={format}
            options={FEED_FORMATS}
            names={t.formats}
            onChange={setFormat}
            disabled={!canEdit}
          />
          <Choice
            label={t.sources.schedule}
            value={schedule}
            options={SCHEDULES}
            names={t.sources.schedules}
            onChange={setSchedule}
            disabled={!canEdit}
          />
        </>
      ) : (
        <>
          <TextField
            label={t.sources.siteUrl}
            type="url"
            value={siteUrl}
            onChange={setSiteUrl}
            required
            disabled={!canEdit}
          />
          <LinesField
            label={t.sources.include}
            value={include}
            onChange={setInclude}
            rows={6}
            disabled={!canEdit}
          />
        </>
      )}
      <ErrorNote error={add.error} />
      <div>
        <Button type="submit" disabled={!canEdit || add.isPending}>
          {t.sources.add}
        </Button>
      </div>
    </form>
  );
}

export function SourceList({ siteId, canEdit }: { siteId: string; canEdit: boolean }) {
  const { t, locale } = useI18n();
  const { data } = useQuery(sourcesQuery(siteId));
  const [queued, setQueued] = useState<string | null>(null);
  const sync = useMutation({
    mutationFn: (id: string) =>
      api(`/sites/${siteId}/sources/${id}/sync`, null, { method: 'POST' }),
    onSuccess: (_, id) => setQueued(id),
  });
  if (!data) return <p>{t.loading}</p>;
  if (data.sources.length === 0) return <p className="text-muted-foreground">{t.sources.none}</p>;
  const name = (s: DataSource) =>
    s.connectorId === 'feed'
      ? t.sources.feed
      : s.connectorId === 'crawler'
        ? t.sources.crawler
        : t.sources.push;
  return (
    <div className="grid gap-2">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t.sources.title}</TableHead>
            <TableHead>{t.sources.items}</TableHead>
            <TableHead>{t.sources.lastSync}</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.sources.map((s) => (
            <TableRow key={s.id}>
              <TableCell>
                <div className="font-medium">{name(s)}</div>
                <div className="max-w-xs truncate text-muted-foreground text-xs">{s.url}</div>
              </TableCell>
              <TableCell>{s.items}</TableCell>
              <TableCell>
                {s.lastSyncAt ? formatDate(s.lastSyncAt, locale) : t.sources.never}{' '}
                {s.lastStatus && (
                  <Badge
                    variant={
                      s.lastStatus === 'failed' || s.lastStatus === 'held'
                        ? 'destructive'
                        : 'secondary'
                    }
                  >
                    {t.sources.status[s.lastStatus]}
                  </Badge>
                )}
                {s.lastMessage && (
                  <div className="text-muted-foreground text-xs">{s.lastMessage}</div>
                )}
              </TableCell>
              <TableCell>
                {s.connectorId !== 'push' && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canEdit}
                    onClick={() => sync.mutate(s.id)}
                  >
                    {t.sources.syncNow}
                  </Button>
                )}
                {queued === s.id && <div className="text-xs">{t.sources.syncQueued}</div>}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {data.waitingForIndex > 0 && (
        <p className="text-muted-foreground text-sm" role="status">
          {t.sources.waiting(data.waitingForIndex)}
        </p>
      )}
    </div>
  );
}

/** Settings a merchant edits: addresses, language, tone, topics, contacts and links. */
export function SettingsForm({ site, canEdit }: { site: SiteDetail; canEdit: boolean }) {
  const { t } = useI18n();
  const [origins, setOrigins] = useState(site.allowedOrigins);
  const [locale, setLocale] = useState(site.defaultLocale);
  const [tone, setTone] = useState(site.settings.tone);
  const [topics, setTopics] = useState(site.settings.topics);
  const [email, setEmail] = useState(site.settings.handover.email ?? '');
  const [phone, setPhone] = useState(site.settings.handover.phone ?? '');
  const [hours, setHours] = useState(site.settings.handover.openingHours ?? '');
  const [privacyUrl, setPrivacyUrl] = useState(site.settings.privacyUrl ?? '');
  const [shopUrl, setShopUrl] = useState(site.settings.shopUrl ?? '');
  const save = useMutation({
    mutationFn: () =>
      api(`/sites/${site.id}`, SiteDetailSchema, {
        method: 'PATCH',
        body: {
          allowedOrigins: origins,
          defaultLocale: locale,
          settings: {
            tone,
            topics,
            handover: {
              ...(email.trim() ? { email: email.trim() } : {}),
              ...(phone.trim() ? { phone: phone.trim() } : {}),
              ...(hours.trim() ? { openingHours: hours.trim() } : {}),
            },
            privacyUrl: privacyUrl.trim() || null,
            shopUrl: shopUrl.trim() || null,
          },
        },
      }),
    onSuccess: (saved) => queryClient.setQueryData(['sites', site.id], saved),
  });

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <LinesField
        label={t.site.origins}
        hint={t.site.originsHint}
        value={origins}
        onChange={setOrigins}
        disabled={!canEdit}
      />
      <LocaleChoice value={locale} onChange={setLocale} disabled={!canEdit} />
      <Choice
        label={t.site.tone}
        value={tone}
        options={['neutral', 'friendly', 'formal'] as const}
        names={t.site.tones}
        onChange={setTone}
        disabled={!canEdit}
      />
      <LinesField
        label={t.site.topics}
        hint={t.site.topicsHint}
        value={topics}
        onChange={setTopics}
        disabled={!canEdit}
      />
      <h3 className="font-medium">{t.site.contactTitle}</h3>
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField
          label={t.site.contactEmail}
          type="email"
          value={email}
          onChange={setEmail}
          disabled={!canEdit}
        />
        <TextField
          label={t.site.contactPhone}
          value={phone}
          onChange={setPhone}
          disabled={!canEdit}
        />
        <TextField
          label={t.site.openingHours}
          value={hours}
          onChange={setHours}
          disabled={!canEdit}
        />
      </div>
      <TextField
        label={t.site.shopUrl}
        type="url"
        value={shopUrl}
        onChange={setShopUrl}
        disabled={!canEdit}
      />
      <TextField
        label={t.site.privacyUrl}
        type="url"
        value={privacyUrl}
        onChange={setPrivacyUrl}
        disabled={!canEdit}
      />
      <ErrorNote error={save.error} />
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={!canEdit || save.isPending}>
          {t.save}
        </Button>
        {save.isSuccess && <span role="status">{t.saved}</span>}
      </div>
    </form>
  );
}
