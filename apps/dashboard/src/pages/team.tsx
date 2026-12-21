import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import { authClient } from '@/auth-client.ts';
import { Page, TextField } from '@/components/form.tsx';
import { Choice } from '@/components/site-parts.tsx';
import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Card, CardContent } from '@/components/ui/card.tsx';
import { useI18n } from '@/i18n.tsx';
import { meQuery, queryClient } from '@/queries.ts';

const teamQuery = {
  queryKey: ['team'],
  queryFn: async () => {
    const { data, error } = await authClient.organization.getFullOrganization();
    if (error) throw new Error(error.message);
    return data;
  },
};

export function TeamPage() {
  const { t } = useI18n();
  const { data: me } = useQuery(meQuery);
  const { data: team } = useQuery(teamQuery);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'member'>('member');
  const canEdit = me?.organization?.role !== 'member';
  const invite = useMutation({
    mutationFn: async () => {
      const { error } = await authClient.organization.inviteMember({ email: email.trim(), role });
      if (error) throw new Error(error.message);
    },
    onSuccess: async () => {
      setEmail('');
      await queryClient.invalidateQueries({ queryKey: teamQuery.queryKey });
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    invite.mutate();
  }

  const roleName = (r: string) => t.team.roles[r as keyof typeof t.team.roles] ?? r;
  return (
    <Page title={t.team.title}>
      <section className="grid gap-2">
        <h2 className="font-medium">{t.team.members}</h2>
        <ul className="grid gap-1">
          {team?.members.map((m) => (
            <li key={m.id}>
              {m.user.name} ({m.user.email}) – {roleName(m.role)}
            </li>
          ))}
        </ul>
      </section>
      {(team?.invitations.filter((i) => i.status === 'pending').length ?? 0) > 0 && (
        <section className="grid gap-2">
          <h2 className="font-medium">{t.team.pending}</h2>
          <ul className="grid gap-1">
            {team?.invitations
              .filter((i) => i.status === 'pending')
              .map((i) => (
                <li key={i.id}>
                  {i.email} – {roleName(i.role ?? 'member')}
                </li>
              ))}
          </ul>
        </section>
      )}
      {canEdit && (
        <form className="grid max-w-md gap-4" onSubmit={submit}>
          <TextField label={t.auth.email} type="email" value={email} onChange={setEmail} required />
          <Choice
            label={t.team.role}
            value={role}
            options={['member', 'admin'] as const}
            names={t.team.roles}
            onChange={setRole}
          />
          {invite.isSuccess && <p role="status">{t.team.invited}</p>}
          {invite.error && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{t.error}</AlertDescription>
            </Alert>
          )}
          <div>
            <Button type="submit" disabled={invite.isPending}>
              {t.team.invite}
            </Button>
          </div>
        </form>
      )}
    </Page>
  );
}

export function InvitationPage() {
  const { t } = useI18n();
  const { id } = useParams({ strict: false }) as { id: string };
  const navigate = useNavigate();
  const { data: me } = useQuery(meQuery);
  const accept = useMutation({
    mutationFn: async () => {
      const { data, error } = await authClient.organization.acceptInvitation({ invitationId: id });
      if (error) throw new Error(error.message);
      await authClient.organization.setActive({
        organizationId: data?.invitation.organizationId ?? null,
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      await navigate({ to: '/' });
    },
  });
  return (
    <Page title={t.team.acceptTitle}>
      <Card>
        <CardContent className="grid gap-4">
          {me ? (
            <div>
              <Button onClick={() => accept.mutate()} disabled={accept.isPending}>
                {t.team.accept}
              </Button>
            </div>
          ) : (
            <p>
              {t.team.acceptSignIn}{' '}
              <Link to="/sign-in" className="underline">
                {t.auth.signIn}
              </Link>
            </p>
          )}
          {accept.error && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{t.error}</AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>
    </Page>
  );
}
