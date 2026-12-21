import { type ReactNode, useId, useState } from 'react';
import { ApiError } from '@/api.ts';
import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Label } from '@/components/ui/label.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import { useI18n } from '@/i18n.tsx';

export function Field(props: {
  label: string;
  hint?: string | undefined;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{props.label}</Label>
      {props.children(id)}
      {props.hint && <p className="text-muted-foreground text-xs">{props.hint}</p>}
    </div>
  );
}

export function TextField(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string | undefined;
  type?: string | undefined;
  required?: boolean | undefined;
  autoComplete?: string | undefined;
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
}) {
  return (
    <Field label={props.label} hint={props.hint}>
      {(id) => (
        <Input
          id={id}
          type={props.type ?? 'text'}
          value={props.value}
          required={props.required}
          autoComplete={props.autoComplete}
          placeholder={props.placeholder}
          disabled={props.disabled}
          onChange={(e) => props.onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

export function LinesField(props: {
  label: string;
  value: string[];
  onChange: (value: string[]) => void;
  hint?: string | undefined;
  disabled?: boolean | undefined;
  rows?: number | undefined;
}) {
  // Keeps what the merchant types (also empty lines) until the value is used.
  const [text, setText] = useState(props.value.join('\n'));
  return (
    <Field label={props.label} hint={props.hint}>
      {(id) => (
        <Textarea
          id={id}
          rows={props.rows ?? 3}
          value={text}
          disabled={props.disabled}
          onChange={(e) => {
            setText(e.target.value);
            props.onChange(
              e.target.value
                .split('\n')
                .map((line) => line.trim())
                .filter(Boolean),
            );
          }}
        />
      )}
    </Field>
  );
}

/** The message of a failed request, in the merchant's language where we know the case. */
export function ErrorNote({ error }: { error: unknown }) {
  const { t } = useI18n();
  if (!error) return null;
  const message =
    error instanceof ApiError
      ? error.code === 'forbidden'
        ? t.notAllowed
        : error.code === 'invalid_request'
          ? error.message
          : t.error
      : t.error;
  return (
    <Alert variant="destructive" role="alert">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

export function CopyBox({ label, value }: { label: string; value: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <Field label={label}>
      {(id) => (
        <div className="flex gap-2">
          <Textarea
            id={id}
            readOnly
            rows={Math.min(4, Math.ceil(value.length / 70))}
            value={value}
            className="font-mono text-xs"
            onFocus={(e) => e.target.select()}
          />
          <Button
            type="button"
            variant="outline"
            onClick={async () => {
              await navigator.clipboard?.writeText(value).catch(() => undefined);
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            }}
          >
            {copied ? t.copied : t.copy}
          </Button>
        </div>
      )}
    </Field>
  );
}

export function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto grid w-full max-w-4xl gap-6 p-6">
      <h1 className="font-semibold text-2xl">{title}</h1>
      {children}
    </main>
  );
}
