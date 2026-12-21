import { createServer, type Socket } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { createSmtpMailer, emailText } from '../src/index.ts';

describe('emailText', () => {
  it('has every e-mail in Czech and English, with the link', () => {
    const emails = [
      { kind: 'verify-email', name: 'Jana', url: 'https://dash.example/v?t=1' },
      { kind: 'reset-password', name: 'Jana', url: 'https://dash.example/r?t=1' },
      {
        kind: 'invitation',
        inviter: 'Jana',
        organization: 'Kola',
        url: 'https://dash.example/i/1',
      },
      {
        kind: 'budget',
        level: 80,
        shop: 'Kola',
        spentUsd: 1.6,
        budgetUsd: 2,
        url: 'https://d.example/',
      },
      {
        kind: 'budget',
        level: 100,
        shop: 'Kola',
        spentUsd: 2.01,
        budgetUsd: 2,
        url: 'https://d.example/',
      },
    ] as const;
    for (const email of emails) {
      const cs = emailText(email, 'cs');
      const en = emailText(email, 'en');
      expect(cs.subject).not.toBe(en.subject);
      for (const text of [cs.text, en.text]) expect(text).toContain(email.url);
    }
    expect(emailText(emails[3], 'en').text).toContain('$1.60 of its $2.00 budget');
    expect(emailText(emails[3], 'cs').text).toMatch(/1,60\s*US\$/);
  });
});

/** A minimal SMTP server: enough for nodemailer to deliver one message. */
const received: string[] = [];
const server = createServer((socket: Socket) => {
  let data = false;
  let body = '';
  socket.write('220 test ESMTP\r\n');
  socket.on('data', (chunk) => {
    for (const line of chunk.toString().split('\r\n')) {
      if (data) {
        if (line === '.') {
          data = false;
          received.push(body);
          socket.write('250 OK\r\n');
        } else body += `${line}\n`;
        continue;
      }
      const command = line.slice(0, 4).toUpperCase();
      if (command === 'EHLO') socket.write('250 test\r\n');
      else if (command === 'DATA') {
        data = true;
        socket.write('354 go\r\n');
      } else if (command === 'QUIT') socket.end('221 bye\r\n');
      else if (line) socket.write('250 OK\r\n');
    }
  });
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = (server.address() as { port: number }).port;
afterAll(() => server.close());

describe('createSmtpMailer', () => {
  it('sends plain text from the configured sender', async () => {
    const mailer = createSmtpMailer({
      url: `smtp://127.0.0.1:${port}`,
      from: 'E-shop chat <noreply@chat.example>',
    });
    await mailer.send({ to: 'jana@shop.example', subject: 'Ahoj', text: 'Řádek <b>1</b>' });
    mailer.close();
    expect(received).toHaveLength(1);
    expect(received[0]).toContain('From: "E-shop chat" <noreply@chat.example>');
    expect(received[0]).toContain('To: jana@shop.example');
    expect(received[0]).toContain('Content-Type: text/plain');
    expect(received[0]).not.toContain('text/html');
  });

  it('refuses a remote server without TLS and hides the address in errors', async () => {
    const mailer = createSmtpMailer({
      url: 'smtp://user:secret@127.0.0.2:9',
      from: 'noreply@chat.example',
    });
    const error = await mailer
      .send({ to: 'jana@shop.example', subject: 'x', text: 'x' })
      .catch((e: Error) => e);
    mailer.close();
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/^E-mail not sent/);
    expect((error as Error).message).not.toContain('jana@shop.example');
    expect((error as Error).message).not.toContain('secret');
  });
});
