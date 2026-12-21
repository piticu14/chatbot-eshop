import type { Mailer, MailMessage } from './mailer.ts';

/** Keeps messages in memory instead of sending them. */
export function createMemoryMailer(): Mailer & { sent: MailMessage[]; fail: boolean } {
  const mailer = {
    sent: [] as MailMessage[],
    /** Set to make every send fail. */
    fail: false,
    async send(message: MailMessage) {
      if (mailer.fail) throw new Error('E-mail not sent: test failure');
      mailer.sent.push(message);
    },
    close() {},
  };
  return mailer;
}
