import { redact } from '@eshop-chat/contracts';
import { createTransport } from 'nodemailer';

export interface MailMessage {
  to: string;
  subject: string;
  /** Plain text only: nothing a merchant or shopper typed can turn into HTML. */
  text: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
  close(): void;
}

/**
 * SMTP (B-12, ADR 0013). Locally `smtp://127.0.0.1:11025` is Mailpit, which keeps every message on
 * this machine. A real provider needs `smtps://user:password@host:465` (or STARTTLS on 587, which
 * nodemailer requires for `smtp://` hosts other than localhost).
 */
export function createSmtpMailer(options: { url: string; from: string }): Mailer {
  const url = new URL(options.url);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  const transport = createTransport({
    url: options.url,
    // Never send credentials in clear text to anything but this machine.
    requireTLS: url.protocol === 'smtp:' && !local,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  return {
    async send(message) {
      try {
        await transport.sendMail({ from: options.from, ...message });
      } catch (error) {
        // The SMTP error may quote the address or the server's credentials prompt.
        const reason = error instanceof Error ? redact(error.message) : 'unknown';
        throw new Error(`E-mail not sent: ${reason}`);
      }
    },
    close: () => transport.close(),
  };
}
