import type { ConversationSummary } from '@eshop-chat/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/api.ts';
import { ErrorNote, Page } from '@/components/form.tsx';
import { Choice } from '@/components/site-parts.tsx';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table.tsx';
import { formatDate, useI18n } from '@/i18n.tsx';
import {
  conversationQuery,
  conversationsQuery,
  meQuery,
  queryClient,
  sitesQuery,
} from '@/queries.ts';

const FILTERS = ['all', 'any', 'up', 'down'] as const;

function Rows({ filter }: { filter: { siteId?: string; feedback?: string; before?: string } }) {
  const { t, locale } = useI18n();
  const { data } = useQuery(conversationsQuery(filter));
  const [more, setMore] = useState<string | null>(null);
  if (!data)
    return (
      <TableRow>
        <TableCell colSpan={4}>{t.loading}</TableCell>
      </TableRow>
    );
  return (
    <>
      {data.conversations.map((c: ConversationSummary) => (
        <TableRow key={c.id}>
          <TableCell className="whitespace-nowrap">{formatDate(c.lastMessageAt, locale)}</TableCell>
          <TableCell className="max-w-md">
            <Link to="/conversations/$id" params={{ id: c.id }} className="line-clamp-2 underline">
              {c.firstQuestion || '—'}
            </Link>
            {c.verifiedCustomer && <Badge variant="secondary">{t.conversations.verified}</Badge>}
          </TableCell>
          <TableCell>{c.messages}</TableCell>
          <TableCell className="whitespace-nowrap">
            {c.feedbackUp > 0 && (
              <span className="mr-2 inline-flex items-center gap-1" title={t.conversations.up}>
                <ThumbsUp className="size-4" aria-label={t.conversations.up} /> {c.feedbackUp}
              </span>
            )}
            {c.feedbackDown > 0 && (
              <span
                className="inline-flex items-center gap-1 text-destructive"
                title={t.conversations.down}
              >
                <ThumbsDown className="size-4" aria-label={t.conversations.down} /> {c.feedbackDown}
              </span>
            )}
          </TableCell>
        </TableRow>
      ))}
      {more && <Rows filter={{ ...filter, before: more }} />}
      {data.next && !more && (
        <TableRow>
          <TableCell colSpan={4}>
            <Button variant="outline" size="sm" onClick={() => setMore(data.next)}>
              {t.conversations.more}
            </Button>
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

export function ConversationsPage() {
  const { t } = useI18n();
  const { data: sites } = useQuery(sitesQuery);
  const [siteId, setSiteId] = useState('all');
  const [feedback, setFeedback] = useState<(typeof FILTERS)[number]>('all');
  const siteOptions = ['all', ...(sites?.sites.map((s) => s.id) ?? [])];
  const siteNames = Object.fromEntries([
    ['all', t.conversations.allSites],
    ...(sites?.sites.map((s) => [s.id, s.allowedOrigins[0] ?? s.siteKey]) ?? []),
  ]) as Record<string, string>;
  const filter = {
    ...(siteId !== 'all' ? { siteId } : {}),
    ...(feedback !== 'all' ? { feedback } : {}),
  };
  return (
    <Page title={t.conversations.title}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Choice
          label={t.site.sites}
          value={siteId}
          options={siteOptions}
          names={siteNames}
          onChange={setSiteId}
        />
        <Choice
          label={t.conversations.feedback}
          value={feedback}
          options={FILTERS}
          names={{
            all: t.conversations.any,
            any: t.conversations.rated,
            up: t.conversations.up,
            down: t.conversations.down,
          }}
          onChange={setFeedback}
        />
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t.conversations.started}</TableHead>
            <TableHead>{t.conversations.question}</TableHead>
            <TableHead>{t.conversations.messages}</TableHead>
            <TableHead>{t.conversations.feedback}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <Rows key={JSON.stringify(filter)} filter={filter} />
        </TableBody>
      </Table>
    </Page>
  );
}

export function ConversationPage() {
  const { t, locale } = useI18n();
  const { id } = useParams({ strict: false }) as { id: string };
  const { data } = useQuery(conversationQuery(id));
  const { data: me } = useQuery(meQuery);
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => api(`/conversations/${id}`, null, { method: 'DELETE' }),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: conversationQuery(id).queryKey });
      await queryClient.invalidateQueries({ queryKey: ['conversations'] });
      await navigate({ to: '/conversations' });
    },
  });
  const canEdit = me?.organization?.role !== 'member';
  return (
    <Page title={t.conversations.title}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link to="/conversations" className="text-sm underline">
          {t.back}
        </Link>
        {canEdit && data && (
          <div className="flex items-center gap-2">
            {confirming && <span className="text-sm">{t.conversations.deleteConfirm}</span>}
            <Button
              variant={confirming ? 'destructive' : 'outline'}
              size="sm"
              title={t.conversations.deleteHint}
              disabled={remove.isPending}
              onClick={() => (confirming ? remove.mutate() : setConfirming(true))}
            >
              {t.conversations.delete}
            </Button>
          </div>
        )}
      </div>
      <ErrorNote error={remove.error} />
      {!data ? (
        <p>{t.loading}</p>
      ) : (
        <ol className="grid gap-3">
          {data.messageList.map((m) => (
            <li
              key={m.id}
              className={
                m.role === 'user'
                  ? 'ml-auto max-w-[80%] rounded-lg bg-primary px-3 py-2 text-primary-foreground'
                  : 'mr-auto max-w-[80%] rounded-lg bg-muted px-3 py-2'
              }
            >
              <div className="mb-1 text-xs opacity-70">
                {m.role === 'user' ? t.conversations.shopper : t.conversations.assistant} ·{' '}
                {formatDate(m.createdAt, locale)}
                {m.feedback === 'up' && (
                  <ThumbsUp className="ml-2 inline size-3" aria-label={t.conversations.up} />
                )}
                {m.feedback === 'down' && (
                  <ThumbsDown className="ml-2 inline size-3" aria-label={t.conversations.down} />
                )}
              </div>
              {/* Plain text: what shoppers and the model wrote is never rendered as HTML. */}
              <p className="whitespace-pre-wrap break-words">
                {m.content || t.conversations.notFinished}
              </p>
            </li>
          ))}
        </ol>
      )}
    </Page>
  );
}
