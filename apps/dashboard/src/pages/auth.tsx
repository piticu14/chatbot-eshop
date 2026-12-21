import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { type FormEvent, type ReactNode, useState } from 'react';
import { authClient } from '@/auth-client.ts';
import { TextField } from '@/components/form.tsx';
import { LanguageSwitch } from '@/components/language-switch.tsx';
import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card.tsx';
import { useI18n } from '@/i18n.tsx';
import { queryClient } from '@/queries.ts';

function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center bg-muted/40 p-6">
      <Card className="w-full max-w-sm">
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>{title}</CardTitle>
          <LanguageSwitch />
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </main>
  );
}

function Message({ text, error }: { text: string | null; error?: boolean }) {
  if (!text) return null;
  return (
    <Alert variant={error ? 'destructive' : 'default'} role={error ? 'alert' : 'status'}>
      <AlertDescription>{text}</AlertDescription>
    </Alert>
  );
}

/** Better Auth's error code to our text. */
function authError(
  code: string | undefined,
  status: number | undefined,
  t: ReturnType<typeof useI18n>['t'],
) {
  if (status === 429) return t.auth.tooMany;
  if (code === 'EMAIL_NOT_VERIFIED') return t.auth.notVerified;
  if (code === 'INVALID_EMAIL_OR_PASSWORD') return t.auth.wrong;
  if (code?.startsWith('USER_ALREADY_EXISTS')) return t.auth.exists;
  if (code === 'PASSWORD_TOO_SHORT') return t.auth.passwordHint;
  return t.error;
}

export function SignInPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const { error } = await authClient.signIn.email({
      email,
      password,
      callbackURL: `${window.location.origin}/`,
    });
    setBusy(false);
    if (error) return setError(authError(error.code, error.status, t));
    await queryClient.invalidateQueries();
    await navigate({ to: '/' });
  }

  return (
    <AuthCard title={t.auth.signInTitle}>
      <form className="grid gap-4" onSubmit={submit}>
        <TextField
          label={t.auth.email}
          type="email"
          value={email}
          onChange={setEmail}
          required
          autoComplete="email"
        />
        <TextField
          label={t.auth.password}
          type="password"
          value={password}
          onChange={setPassword}
          required
          autoComplete="current-password"
        />
        <Message text={error} error />
        <Button type="submit" disabled={busy}>
          {t.auth.signIn}
        </Button>
        <p className="text-sm">
          {t.auth.noAccount}{' '}
          <Link to="/sign-up" className="underline">
            {t.auth.signUp}
          </Link>
          {' · '}
          <Link to="/forgot-password" className="underline">
            {t.auth.forgot}
          </Link>
        </p>
      </form>
    </AuthCard>
  );
}

export function SignUpPage() {
  const { t, locale } = useI18n();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const { error } = await authClient.signUp.email({
      name,
      email,
      password,
      callbackURL: `${window.location.origin}/`,
      // An additional field on our user table (the e-mail language).
      ...({ locale } as object),
    });
    setBusy(false);
    if (error) return setError(authError(error.code, error.status, t));
    setSent(true);
  }

  if (sent) {
    return (
      <AuthCard title={t.auth.checkEmailTitle}>
        <p role="status">{t.auth.checkEmail}</p>
      </AuthCard>
    );
  }
  return (
    <AuthCard title={t.auth.signUpTitle}>
      <form className="grid gap-4" onSubmit={submit}>
        <TextField
          label={t.auth.name}
          value={name}
          onChange={setName}
          required
          autoComplete="name"
        />
        <TextField
          label={t.auth.email}
          type="email"
          value={email}
          onChange={setEmail}
          required
          autoComplete="email"
        />
        <TextField
          label={t.auth.password}
          type="password"
          value={password}
          onChange={setPassword}
          hint={t.auth.passwordHint}
          required
          autoComplete="new-password"
        />
        <Message text={error} error />
        <Button type="submit" disabled={busy}>
          {t.auth.signUp}
        </Button>
        <p className="text-sm">
          {t.auth.haveAccount}{' '}
          <Link to="/sign-in" className="underline">
            {t.auth.signIn}
          </Link>
        </p>
      </form>
    </AuthCard>
  );
}

export function ForgotPasswordPage() {
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    await authClient.requestPasswordReset({
      email,
      redirectTo: `${window.location.origin}/reset-password`,
    });
    // The same answer whether the account exists or not.
    setSent(true);
  }

  return (
    <AuthCard title={t.auth.resetTitle}>
      {sent ? (
        <p role="status">{t.auth.resetSent}</p>
      ) : (
        <form className="grid gap-4" onSubmit={submit}>
          <TextField
            label={t.auth.email}
            type="email"
            value={email}
            onChange={setEmail}
            required
            autoComplete="email"
          />
          <Button type="submit">{t.auth.resetSend}</Button>
        </form>
      )}
    </AuthCard>
  );
}

export function ResetPasswordPage() {
  const { t } = useI18n();
  const { token, error: linkError } = useSearch({ strict: false }) as {
    token?: string;
    error?: string;
  };
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(
    linkError || !token ? t.auth.resetInvalid : null,
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    const { error } = await authClient.resetPassword({ newPassword: password, token: token ?? '' });
    if (error)
      return setError(
        error.code === 'PASSWORD_TOO_SHORT' ? t.auth.passwordHint : t.auth.resetInvalid,
      );
    setDone(true);
  }

  return (
    <AuthCard title={t.auth.resetTitle}>
      {done ? (
        <p role="status">
          {t.auth.resetDone}{' '}
          <Link to="/sign-in" className="underline">
            {t.auth.signIn}
          </Link>
        </p>
      ) : (
        <form className="grid gap-4" onSubmit={submit}>
          <TextField
            label={t.auth.newPassword}
            type="password"
            value={password}
            onChange={setPassword}
            hint={t.auth.passwordHint}
            required
            autoComplete="new-password"
          />
          <Message text={error} error />
          <Button type="submit" disabled={!token}>
            {t.save}
          </Button>
        </form>
      )}
    </AuthCard>
  );
}
