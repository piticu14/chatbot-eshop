import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';

const API = 'http://127.0.0.1:18787';
const SITE = 'http://127.0.0.1:15173';

const CS = { open: /Otevřít chat/, dialog: 'AI asistent', input: 'Váš dotaz', send: 'Odeslat' };
const EN = { open: /Open chat/, dialog: 'AI assistant', input: 'Your question', send: 'Send' };

async function openChat(page: Page, path = 'shoptet', t = CS) {
  await page.goto(`${SITE}/${path}`);
  await page.getByRole('button', { name: t.open }).click();
  const chat = page.getByRole('dialog', { name: t.dialog });
  await expect(chat.getByText(/Testovací obchod/).first()).toBeVisible();
  return chat;
}

async function ask(page: Page, text: string) {
  const chat = page.getByRole('dialog');
  await chat.getByRole('textbox').fill(text);
  await chat.getByRole('textbox').press('Enter');
  return chat;
}

/** Answers every question with these stream parts instead of the real API. */
async function fakeAnswer(page: Page, parts: object[]) {
  const all = [
    { type: 'start', messageId: 'msg_x', messageMetadata: { conversationId: 'conv_x' } },
    ...parts,
    { type: 'finish' },
  ];
  await page.route(`${API}/v1/chat/messages`, (route) =>
    route.request().method() === 'OPTIONS'
      ? route.continue()
      : route.fulfill({
          contentType: 'text/event-stream',
          headers: { 'access-control-allow-origin': '*' },
          body: `${all.map((p) => `data: ${JSON.stringify(p)}\n\n`).join('')}data: [DONE]\n\n`,
        }),
  );
}

for (const [path, t] of [
  ['plain', CS],
  ['shoptet', CS],
  ['woocommerce', EN],
] as const) {
  test(`works on the ${path} page`, async ({ page }) => {
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));

    const chat = await openChat(page, path, t);
    await chat.getByRole('textbox', { name: t.input }).fill('Boty do deště?');
    await chat.getByRole('button', { name: t.send }).click();
    await expect(chat.getByText('Boty do deště?')).toBeVisible();
    // The card comes after the whole streamed answer, which is slow in a busy browser.
    await expect(chat.getByRole('link', { name: /TrailCo Trail X/ })).toBeVisible({
      timeout: 15_000,
    });
    await expect(chat.getByRole('link', { name: 'Doprava a dodání' })).toBeVisible();
    await expect(chat.locator('strong', { hasText: 'zkušební odpověď' })).toBeVisible();
    await expect(chat.getByText(/2.290/)).toBeVisible();

    // The page's styles must not reach the widget.
    const style = await chat.getByRole('textbox').evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.fontSize, s.letterSpacing, s.textTransform, s.opacity];
    });
    expect(style).toEqual(['16px', 'normal', 'none', '1']);
    const color = await chat
      .locator('.text p')
      .first()
      .evaluate((el) => getComputedStyle(el).color);
    expect(color).toBe('rgb(26, 29, 35)');

    // Inside the visible window, and on top of everything the shop shows.
    const viewport = page.viewportSize() ?? { width: 0, height: 0 };
    const box = await chat.boundingBox();
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(viewport.height + 1);
    const onTop = await chat.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.bottom - 12)?.localName;
    });
    expect(onTop).toBe('eshop-chat');
    expect(problems).toEqual([]);
  });
}

test('makes no request before the shopper opens the chat', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', (r) => r.url().startsWith(API) && calls.push(r.url()));
  await page.goto(`${SITE}/shoptet`, { waitUntil: 'networkidle' });
  expect(calls).toEqual([]);
});

test('says it is an AI, warns about sensitive data and offers a person', async ({ page }) => {
  const chat = await openChat(page);
  await expect(chat.getByText(/jsem AI asistent obchodu Testovací obchod/)).toBeVisible();
  await expect(chat.getByText(/Nepište sem platební/)).toBeVisible();
  await expect(chat.getByRole('link', { name: 'Ochrana osobních údajů' })).toBeVisible();
  await chat.getByRole('button', { name: 'Kontaktovat člověka' }).click();
  await expect(chat.getByRole('link', { name: 'info@shop.example' })).toBeVisible();
  await expect(chat.getByRole('link', { name: '+420 123 456 789' })).toHaveAttribute(
    'href',
    'tel:+420123456789',
  );
});

test('keeps the chat on the next page and continues the conversation', async ({
  page,
  isMobile,
}) => {
  await openChat(page);
  const chat = await ask(page, 'Boty?');
  await expect(chat.getByRole('button', { name: 'Užitečná odpověď', exact: true })).toBeVisible();
  await chat.getByRole('link', { name: /TrailCo Trail X/ }).click();
  await expect(page.getByRole('heading', { name: 'Detail produktu' })).toBeVisible();
  if (isMobile) {
    // The chat fills a phone's screen, so it must not hide the product the shopper just opened.
    await expect(chat).toHaveCount(0);
    await page.getByRole('button', { name: CS.open }).click();
  }
  await expect(chat.getByText('Boty?')).toBeVisible();

  const request = page.waitForRequest(`${API}/v1/chat/messages`);
  await ask(page, 'A jiné?');
  expect((await request).postDataJSON()).toEqual({
    text: 'A jiné?',
    conversationId: expect.stringMatching(/^conv_/),
  });
  await expect(chat.getByRole('link', { name: /TrailCo Trail X/ })).toHaveCount(2);
});

test('stops a long answer', async ({ page }) => {
  await openChat(page);
  const chat = await ask(page, '/dlouhá');
  await expect(chat.getByText(/Toto je věta/)).toBeVisible();
  await chat.getByRole('button', { name: 'Zastavit odpověď' }).click();
  await expect(chat.getByRole('log').getByText('Odpověď byla zastavena.')).toBeVisible();
  const text = await chat.locator('.text').textContent();
  await page.waitForTimeout(400);
  expect(await chat.locator('.text').textContent()).toBe(text);
  await ask(page, 'Boty?');
  await expect(chat.getByRole('link', { name: /TrailCo/ })).toBeVisible();
});

test('shows a failure and retries', async ({ page }) => {
  await openChat(page);
  const chat = await ask(page, '/chyba');
  await expect(chat.getByRole('log').getByText('Odpověď se nepodařilo načíst.')).toBeVisible();
  await fakeAnswer(page, [
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: 'Už to jde.' },
    { type: 'text-end', id: 't' },
  ]);
  await chat.getByRole('button', { name: 'Zkusit znovu' }).click();
  await expect(chat.getByRole('log').getByText('Už to jde.')).toBeVisible();
  await expect(chat.getByRole('log').getByText('Odpověď se nepodařilo načíst.')).toHaveCount(0);
  await expect(chat.locator('.user')).toHaveCount(1);
});

test('rates an answer and starts a new conversation', async ({ page }) => {
  await openChat(page);
  const chat = await ask(page, 'Boty?');
  const saved = page.waitForResponse((r) => r.url().endsWith('/feedback') && r.status() === 204);
  const up = chat.getByRole('button', { name: 'Užitečná odpověď', exact: true });
  await up.click();
  await expect(up).toHaveAttribute('aria-pressed', 'true');
  expect((await saved).request().postDataJSON()).toEqual({ feedback: 'up' });

  await chat.getByRole('button', { name: 'Nová konverzace' }).click();
  await expect(chat.getByText('Boty?')).toHaveCount(0);
  const request = page.waitForRequest(`${API}/v1/chat/messages`);
  await ask(page, 'Znovu');
  expect((await request).postDataJSON()).toEqual({ text: 'Znovu' });
});

test('offers the cart only where the shop listens, and only tells the page', async ({ page }) => {
  await openChat(page);
  const chat = await ask(page, 'Boty?');
  await chat.getByRole('button', { name: /Do košíku/ }).click();
  expect(await page.evaluate('window.added')).toEqual([
    {
      externalId: 'RB-TRX-BLK',
      quantity: 1,
      product: expect.objectContaining({ externalId: 'RB-TRX-BLK' }),
    },
  ]);

  await page.evaluate('sessionStorage.clear()');
  await openChat(page, 'product');
  await ask(page, 'Boty?');
  await expect(chat.getByRole('link', { name: /TrailCo/ })).toBeVisible();
  await expect(chat.getByRole('button', { name: /Do košíku/ })).toHaveCount(0);
});

test('never runs code from an answer, a product or a source', async ({ page }) => {
  const bad = 'javascript:window.hacked=1';
  const html = '<img src=x onerror="window.hacked=1"><script>window.hacked=1</script>';
  const product = {
    externalId: '1',
    name: html,
    url: 'https://shop.example/p',
    imageUrl: bad,
    price: { amount: 10, currency: 'CZK', vatIncluded: true },
    availability: 'in_stock',
  };
  await openChat(page);
  await fakeAnswer(page, [
    { type: 'text-start', id: 't' },
    {
      type: 'text-delta',
      id: 't',
      delta: `${html}\n\n[klikni](${bad}) ![x](${bad}) [ok](https://ok.example/a)`,
    },
    { type: 'text-end', id: 't' },
    {
      type: 'data-products',
      data: [product, { ...product, externalId: '2', name: 'Zlý odkaz', url: bad }],
    },
    { type: 'source-url', sourceId: 's', url: bad, title: 'Zlý zdroj' },
  ]);
  const chat = await ask(page, 'Ahoj');
  await expect(chat.getByRole('button', { name: 'Užitečná odpověď', exact: true })).toBeVisible();
  await expect(chat.locator('.text')).toContainText('<script>window.hacked=1</script>');
  await expect(chat.locator('.text script, .text img, .card img')).toHaveCount(0);
  await expect(chat.getByText('Zlý odkaz')).toHaveCount(0);
  await expect(chat.getByText('Zlý zdroj')).toHaveCount(0);
  const links = await chat
    .locator('a')
    .evaluateAll((all) => all.map((a) => a.getAttribute('href')));
  expect(links.filter((href) => !/^(https?|mailto|tel):/.test(href ?? ''))).toEqual([]);
  const ok = chat.getByRole('link', { name: 'ok', exact: true });
  await expect(ok).toHaveAttribute('rel', 'noopener noreferrer nofollow');
  await expect(ok).toHaveAttribute('target', '_blank');
  expect(await page.evaluate('window.hacked')).toBeUndefined();
});

test('works with the keyboard alone', async ({ page, isMobile, browserName }) => {
  test.skip(isMobile, 'no keyboard');
  // Safari skips buttons on Tab unless the user turns that on; Option+Tab always includes them.
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  await page.goto(`${SITE}/plain`);
  await page.keyboard.press(tab);
  await page.keyboard.press('Enter');
  const chat = page.getByRole('dialog');
  await expect(chat.getByRole('textbox')).toBeFocused();
  await page.keyboard.type('Boty');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('do deště');
  await page.keyboard.press('Enter');
  await expect(chat.locator('.user')).toContainText('Boty\ndo deště');
  await expect(chat.getByRole('button', { name: 'Užitečná odpověď', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(chat).toHaveCount(0);
  await expect(page.getByRole('button', { name: CS.open })).toBeFocused();
  // The shop's own keyboard shortcuts must not react to typing in the chat.
  expect(await page.evaluate('window.hostKeys')).not.toContain('B');
});

test('passes the automated accessibility checks', async ({ page }) => {
  const check = async () => {
    const { violations } = await new AxeBuilder({ page }).include('eshop-chat').analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  };
  await page.goto(`${SITE}/shoptet`);
  await check();
  await openChat(page);
  const chat = await ask(page, 'Boty?');
  await expect(chat.getByRole('button', { name: 'Užitečná odpověď', exact: true })).toBeVisible();
  await chat.getByRole('button', { name: 'Kontaktovat člověka' }).click();
  await check();
});

test('explains limits and outages', async ({ page }) => {
  const fail = (path: string, status: number, code: string) =>
    page.route(`${API}${path}`, (route) =>
      route.request().method() === 'OPTIONS'
        ? route.continue()
        : route.fulfill({
            status,
            headers: { 'access-control-allow-origin': '*' },
            json: { error: { code, message: '' } },
          }),
    );
  await openChat(page);
  await fail('/v1/chat/messages', 429, 'rate_limited');
  const chat = await ask(page, 'Boty?');
  await expect(chat.getByRole('log').getByText(/hodně dotazů/)).toBeVisible();

  await page.evaluate('sessionStorage.clear()');
  await fail('/v1/chat/sessions', 403, 'origin_not_allowed');
  await page.goto(`${SITE}/product`);
  await page.getByRole('button', { name: CS.open }).click();
  await expect(chat.getByText('Chat teď není k dispozici.')).toBeVisible();
  await expect(chat.getByRole('textbox')).toBeDisabled();
});

test('shows what the assistant is looking up before the first word (B-08)', async ({ page }) => {
  await openChat(page);
  const chat = await ask(page, 'Boty?');
  // The fake model announces a catalogue search about 300 ms before its first word.
  await expect(chat.getByText('Hledám v katalogu…')).toBeVisible();
  await expect(chat.getByRole('link', { name: /TrailCo/ }).first()).toBeVisible();
  await expect(chat.getByText('Hledám v katalogu…')).toHaveCount(0);
});

test('shows the bot check inside the panel and sends its token (B-08)', async ({ page }) => {
  // Cloudflare's script is not loaded in tests: a stand-in with the same explicit-render API.
  await page.addInitScript(() => {
    (window as unknown as { turnstile: unknown }).turnstile = {
      render(selector: string, options: { callback: (token: string) => void }) {
        const element = document.querySelector(selector);
        if (element) element.textContent = 'Kontrola robota';
        setTimeout(() => options.callback('solved-token'), 500);
        return 'widget-1';
      },
      remove() {},
    };
  });
  const bodies: unknown[] = [];
  await page.route(`${API}/v1/chat/sessions`, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.continue();
    const body = route.request().postDataJSON();
    bodies.push(body);
    if (!body.challengeToken) {
      return route.fulfill({
        status: 403,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({
          error: {
            code: 'challenge_required',
            message: 'Please confirm you are not a robot',
            challenge: { provider: 'turnstile', siteKey: '1x00000000000000000000AA' },
          },
        }),
      });
    }
    return route.continue();
  });
  await page.goto(`${SITE}/shoptet`);
  await page.getByRole('button', { name: CS.open }).click();
  const chat = page.getByRole('dialog', { name: CS.dialog });
  await expect(chat.getByText(/potvrďte, že nejste robot/)).toBeVisible();
  // In the page's DOM, slotted into the panel: visible to the shopper.
  const check = page.locator('eshop-chat > [slot="challenge"]');
  await expect(check).toHaveText('Kontrola robota');
  await expect(check).toBeVisible();
  await expect(chat.getByText(/potvrďte, že nejste robot/)).toHaveCount(0);
  await expect(page.locator('eshop-chat > [slot="challenge"]')).toHaveCount(0);
  expect(bodies.at(-1)).toMatchObject({ challengeToken: 'solved-token' });
  await ask(page, 'Boty?');
  await expect(chat.getByRole('link', { name: /TrailCo/ }).first()).toBeVisible();
});
