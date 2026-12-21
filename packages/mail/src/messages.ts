import type { MerchantLocale } from '@eshop-chat/contracts';

/**
 * Our e-mails to merchants (B-12), in Czech and English. Names and amounts are inserted as plain
 * text. Links come from our own configuration (DASHBOARD_URL) or from Better Auth.
 */
export type EmailKind =
  | { kind: 'verify-email'; name: string; url: string }
  | { kind: 'reset-password'; name: string; url: string }
  | { kind: 'invitation'; inviter: string; organization: string; url: string }
  | {
      kind: 'budget';
      level: 80 | 100;
      shop: string;
      spentUsd: number;
      budgetUsd: number;
      url: string;
    };

export interface EmailText {
  subject: string;
  text: string;
}

const usd = (value: number, locale: MerchantLocale) =>
  new Intl.NumberFormat(locale === 'cs' ? 'cs-CZ' : 'en-US', {
    style: 'currency',
    currency: 'USD',
  }).format(value);

const SIGNATURE = { cs: 'Tým E-shop chat', en: 'The E-shop chat team' } as const;

export function emailText(email: EmailKind, locale: MerchantLocale): EmailText {
  const lines = (...parts: string[]) => [...parts, '', SIGNATURE[locale]].join('\n');
  const cs = locale === 'cs';
  switch (email.kind) {
    case 'verify-email':
      return cs
        ? {
            subject: 'Potvrďte svůj e-mail',
            text: lines(
              `Dobrý den, ${email.name},`,
              '',
              'potvrďte prosím svůj e-mail kliknutím na tento odkaz:',
              email.url,
              '',
              'Pokud jste si účet nezakládali, tento e-mail ignorujte.',
            ),
          }
        : {
            subject: 'Confirm your e-mail',
            text: lines(
              `Hello ${email.name},`,
              '',
              'please confirm your e-mail address with this link:',
              email.url,
              '',
              'If you did not sign up, ignore this e-mail.',
            ),
          };
    case 'reset-password':
      return cs
        ? {
            subject: 'Nastavení nového hesla',
            text: lines(
              `Dobrý den, ${email.name},`,
              '',
              'nové heslo nastavíte na tomto odkazu (platí 1 hodinu):',
              email.url,
              '',
              'Pokud jste o změnu nežádali, tento e-mail ignorujte. Vaše heslo zůstává stejné.',
            ),
          }
        : {
            subject: 'Set a new password',
            text: lines(
              `Hello ${email.name},`,
              '',
              'set a new password with this link (valid for 1 hour):',
              email.url,
              '',
              'If you did not ask for this, ignore this e-mail. Your password stays the same.',
            ),
          };
    case 'invitation':
      return cs
        ? {
            subject: `Pozvánka do týmu ${email.organization}`,
            text: lines(
              `${email.inviter} vás zve do týmu ${email.organization} v E-shop chatu.`,
              '',
              'Pozvánku přijmete zde (platí 48 hodin):',
              email.url,
            ),
          }
        : {
            subject: `Invitation to ${email.organization}`,
            text: lines(
              `${email.inviter} invites you to the ${email.organization} team on E-shop chat.`,
              '',
              'Accept the invitation here (valid for 48 hours):',
              email.url,
            ),
          };
    case 'budget': {
      const spent = usd(email.spentUsd, locale);
      const budget = usd(email.budgetUsd, locale);
      if (email.level === 80) {
        return cs
          ? {
              subject: `${email.shop}: vyčerpáno 80 % měsíčního rozpočtu`,
              text: lines(
                `Asistent obchodu ${email.shop} tento měsíc spotřeboval ${spent} z rozpočtu ${budget}.`,
                'Po vyčerpání rozpočtu přestane do konce měsíce odpovídat.',
                '',
                'Využití najdete v administraci:',
                email.url,
              ),
            }
          : {
              subject: `${email.shop}: 80% of the monthly budget used`,
              text: lines(
                `The ${email.shop} assistant has used ${spent} of its ${budget} budget this month.`,
                'When the budget is used up, it stops answering until the end of the month.',
                '',
                'See the usage in the dashboard:',
                email.url,
              ),
            };
      }
      return cs
        ? {
            subject: `${email.shop}: rozpočet vyčerpán, asistent neodpovídá`,
            text: lines(
              `Asistent obchodu ${email.shop} vyčerpal měsíční rozpočet ${budget} (${spent}).`,
              'Do konce měsíce zákazníkům neodpovídá. Pro navýšení rozpočtu nám odpovězte na tento e-mail.',
              '',
              email.url,
            ),
          }
        : {
            subject: `${email.shop}: budget used up, the assistant is paused`,
            text: lines(
              `The ${email.shop} assistant has used its monthly budget of ${budget} (${spent}).`,
              'It does not answer shoppers until the end of the month. Reply to this e-mail to raise the budget.',
              '',
              email.url,
            ),
          };
    }
  }
}
