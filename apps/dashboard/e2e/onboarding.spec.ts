import { expect, type Page, test } from '@playwright/test';

const DASHBOARD = 'http://127.0.0.1:15174';
const SHOP = 'http://127.0.0.1:15175';
const MAILPIT = 'http://127.0.0.1:18025';

/** The link in the newest e-mail to this address, from Mailpit (nothing leaves the machine). */
async function mailLink(to: string): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const found = (await (
      await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)
    ).json()) as { messages: { ID: string }[] };
    const id = found.messages[0]?.ID;
    if (id) {
      const message = (await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as {
        Text: string;
      };
      const link = message.Text.match(/https?:\/\/\S+/)?.[0];
      if (link) return link;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`No e-mail to ${to}`);
}

async function signUp(page: Page, email: string) {
  await page.goto(`${DASHBOARD}/sign-up`);
  await page.getByLabel('Jméno').fill('Jana Nováková');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Heslo').fill('správné koně baterie');
  await page.getByRole('button', { name: 'Založit účet' }).click();
  await expect(page.getByText('Poslali jsme vám odkaz')).toBeVisible();
  await page.goto(await mailLink(email));
}

test('a new merchant goes from sign-up to a working widget without help', async ({ page }) => {
  const email = `jana-${crypto.randomUUID().slice(0, 8)}@kola.example`;
  await signUp(page, email);

  // Signed in by the link; no shop yet.
  await page.getByLabel('Název obchodu').fill('Kola Test');
  await page.getByRole('button', { name: 'Vytvořit obchod' }).click();
  await expect(page.getByText('Krok 1 z 3')).toBeVisible();

  await page.getByLabel('Adresa webu').fill(SHOP);
  await page.getByRole('button', { name: 'Pokračovat' }).click();

  // A product feed, updated every 6 hours; the first sync starts at once.
  await expect(page.getByText('Krok 2 z 3')).toBeVisible();
  await page.getByLabel('Adresa feedu').fill(`${SHOP}/feed.xml`);
  await page.getByRole('button', { name: 'Přidat zdroj' }).click();
  await expect(page.getByRole('cell', { name: /Produktový feed/ })).toBeVisible();
  await page.getByRole('button', { name: 'Pokračovat' }).click();

  await expect(page.getByText('Krok 3 z 3')).toBeVisible();
  const snippet = await page.getByLabel('Kód pro vložení').inputValue();
  expect(snippet).toContain('data-site-key="pk_live_');
  await page.getByRole('button', { name: 'Hotovo' }).click();

  // The worker syncs the feed (the list refreshes itself).
  await page.getByRole('link', { name: 'Web', exact: true }).click();
  await page.getByRole('tab', { name: 'Zdroje dat' }).click();
  await expect(async () => {
    await page.reload();
    await page.getByRole('tab', { name: 'Zdroje dat' }).click();
    await expect(page.getByRole('cell', { name: 'OK' })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 60_000 });

  // The shop page with the copied code: the shopper asks and gets an answer.
  const shop = await page.context().newPage();
  await shop.goto(`${SHOP}/shop?snippet=${encodeURIComponent(snippet)}`);
  await shop.getByRole('button', { name: /Otevřít chat/ }).click();
  const chat = shop.getByRole('dialog');
  await expect(chat.getByText(/Kola Test/).first()).toBeVisible();
  await chat.getByRole('textbox').fill('Máte trekové boty?');
  await chat.getByRole('textbox').press('Enter');
  await expect(chat.getByRole('link', { name: /TrailCo Trail X/ })).toBeVisible({
    timeout: 20_000,
  });

  // The merchant sees the conversation.
  await page.getByRole('link', { name: 'Konverzace' }).click();
  await expect(page.getByRole('link', { name: 'Máte trekové boty?' })).toBeVisible();
  await page.getByRole('link', { name: 'Máte trekové boty?' }).click();
  await expect(page.getByText('Asistent ·')).toBeVisible();

  // A shopper asked for deletion (ADR 0014): two clicks, then the conversation is gone.
  await page.getByRole('button', { name: 'Smazat konverzaci' }).click();
  await expect(page.getByText('Opravdu smazat?')).toBeVisible();
  await page.getByRole('button', { name: 'Smazat konverzaci' }).click();
  await expect(page).toHaveURL(/\/conversations$/);
  await expect(page.getByRole('link', { name: 'Máte trekové boty?' })).toHaveCount(0);

  // Shorter retention, then delete the shop and undo it.
  await page.getByRole('link', { name: 'Nastavení' }).click();
  await page.getByRole('combobox', { name: 'Jak dlouho uchovávat konverzace' }).click();
  await page.getByRole('option', { name: '30 dní' }).click();
  await page.getByRole('button', { name: 'Uložit' }).click();
  await expect(page.getByRole('status')).toHaveText('Uloženo');

  const deleteButton = page.getByRole('button', { name: 'Smazat obchod' });
  await expect(deleteButton).toBeDisabled();
  await page.getByLabel(/napište název obchodu/).fill('Kola Test');
  await deleteButton.click();
  await expect(page.getByRole('heading', { name: 'Obchod bude smazán' })).toBeVisible();
  // The chat is off at once. A new visitor (new tab, no stored token) is refused on opening it.
  const visitor = await page.context().newPage();
  await visitor.goto(`${SHOP}/shop?snippet=${encodeURIComponent(snippet)}`);
  const refused = visitor.waitForResponse((r) => r.url().endsWith('/v1/chat/sessions'));
  await visitor.getByRole('button', { name: /Otevřít chat/ }).click();
  expect((await refused).status()).toBe(403);
  await expect(visitor.getByRole('dialog').getByText('Chat teď není k dispozici.')).toBeVisible();
  // The open chat with the old token gets no more answers either.
  await chat.getByRole('textbox').fill('Jste tam?');
  await chat.getByRole('textbox').press('Enter');
  await expect(chat.getByText('Odpověď se nepodařilo načíst.').first()).toBeVisible();

  await page.getByRole('button', { name: 'Zrušit smazání' }).click();
  await expect(page.getByRole('heading', { name: 'Kola Test' })).toBeVisible();
});

test('the dashboard speaks English, and a forgotten password can be reset', async ({ page }) => {
  const email = `petr-${crypto.randomUUID().slice(0, 8)}@kola.example`;
  await page.goto(`${DASHBOARD}/sign-in`);
  await page.getByLabel('Jazyk').selectOption('en');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await page.getByRole('link', { name: 'Create account' }).click();
  await page.getByLabel('Name').fill('Petr');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Password').fill('short');
  await page.getByRole('button', { name: 'Create account' }).click();
  // The browser's own check or ours: a short password is not accepted.
  await expect(page.getByText('We sent you a link')).not.toBeVisible();
  await page.getByLabel('Password').fill('a long enough password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('We sent you a link')).toBeVisible();
  const verify = await mailLink(email);
  await page.goto(verify);
  await expect(page.getByRole('heading', { name: 'Your shop' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();

  await page.getByRole('link', { name: 'Forgot password' }).click();
  await page.getByLabel('E-mail').fill(email);
  await page.getByRole('button', { name: 'Send link' }).click();
  await expect(page.getByText('If the account exists')).toBeVisible();
  // The reset e-mail is the newest one to this address.
  let reset = verify;
  await expect(async () => {
    reset = await mailLink(email);
    expect(reset).toContain('reset-password');
  }).toPass({ timeout: 20_000 });
  await page.goto(reset);
  await page.getByLabel('New password').fill('another long password');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Your password is changed')).toBeVisible();
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Password').fill('another long password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Your shop' })).toBeVisible();
});
