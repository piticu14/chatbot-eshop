import { connectDatabase, createSecretBox, type Database, eq, schema } from '@eshop-chat/db';
import { type AuthDatabase, connectAuthDatabase } from '@eshop-chat/db/auth';
import { createMemoryMailer } from '@eshop-chat/mail/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMerchantAuth } from '../src/merchant/auth.ts';
import { MAX_SITES_PER_TENANT } from '../src/merchant/routes.ts';
import { type Api, errorCode, startApi, urls } from './harness.ts';

/** Merchant sign-in and the merchant API (B-12, ADR 0013), against the real Postgres. */
const DASHBOARD = 'http://dash.example';
const SHOP_ORIGIN = 'https://kola.example';
const PASSWORD = 'correct horse battery';
const mailer = createMemoryMailer();
let api: Api;
let authDatabase: AuthDatabase;
let hookDatabase: Database;
let ipCounter = 0;
const newIp = () => `198.51.100.${(ipCounter++ % 250) + 1}`;

beforeAll(async () => {
  authDatabase = await connectAuthDatabase({ url: urls.auth });
  hookDatabase = await connectDatabase({ url: urls.app, maxConnections: 2 });
  api = await startApi(
    {},
    {
      merchant: {
        auth: createMerchantAuth({
          secret: 'test-secret-that-is-at-least-32-characters',
          baseUrl: DASHBOARD,
          authDatabase,
          database: hookDatabase,
          mailer,
        }),
        authDatabase,
        secrets: createSecretBox(Buffer.alloc(32, 3).toString('base64')),
        config: {
          BETTER_AUTH_URL: DASHBOARD,
          WIDGET_SCRIPT_URL: 'https://cdn.chat.example/widget.js',
          API_PUBLIC_URL: 'https://api.chat.example',
          DEFAULT_TENANT_MONTHLY_BUDGET_USD: 10,
        },
        turnstile: true,
      },
    },
  );
});

afterAll(async () => {
  await api?.close();
  await hookDatabase?.close();
  await authDatabase?.close();
});

/** A browser for one merchant: keeps cookies and sends the dashboard's Origin. */
class Browser {
  cookies = new Map<string, string>();
  ip = newIp();

  async request(
    method: string,
    path: string,
    body?: unknown,
    options: { origin?: string | null; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const headers = new Headers(options.headers);
    if (body !== undefined) headers.set('content-type', 'application/json');
    const origin = options.origin === undefined ? DASHBOARD : options.origin;
    if (origin) headers.set('origin', origin);
    headers.set('x-forwarded-for', this.ip);
    if (this.cookies.size) {
      headers.set('cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    }
    const response = await fetch(`${api.base}${path}`, {
      method,
      headers,
      redirect: 'manual',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = ''] = cookie.split(';');
      const [name = '', value = ''] = pair.split('=');
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    return response;
  }

  get = (path: string) => this.request('GET', path);
  post = (path: string, body: unknown = {}, options?: { origin?: string | null }) =>
    this.request('POST', path, body, options);
  patch = (path: string, body: unknown) => this.request('PATCH', path, body);
  put = (path: string, body: unknown) => this.request('PUT', path, body);
}

const unique = () => crypto.randomUUID().slice(0, 8);

/** The link in the newest e-mail to this address, pointed at the test server. */
async function linkFor(email: string, kind: RegExp): Promise<string> {
  const message = await vi.waitFor(() => {
    const found = mailer.sent.findLast((m) => m.to === email && kind.test(m.subject));
    if (!found) throw new Error('no e-mail yet');
    return found;
  });
  const url = message.text.match(/https?:\/\/\S+/)?.[0] ?? '';
  return url.replace(DASHBOARD, '');
}

/** Signs up and confirms the e-mail; the confirmation link signs in. */
async function newMerchant(options: { locale?: string } = {}) {
  const browser = new Browser();
  const email = `owner-${unique()}@kola.example`;
  const signUp = await browser.post('/api/auth/sign-up/email', {
    name: 'Jana Nováková',
    email,
    password: PASSWORD,
    locale: options.locale ?? 'cs',
  });
  expect(signUp.status).toBe(200);
  const verify = await browser.get(await linkFor(email, /Potvrďte|Confirm/));
  expect(verify.status).toBe(302);
  return { browser, email };
}

async function newShop(name = 'Kola Novák') {
  const merchant = await newMerchant();
  const created = await merchant.browser.post('/api/auth/organization/create', {
    name,
    slug: `kola-${unique()}`,
  });
  expect(created.status).toBe(200);
  const organizationId = ((await created.json()) as { id: string }).id;
  return { ...merchant, organizationId };
}

async function newSite(browser: Browser, origins = [SHOP_ORIGIN]) {
  const response = await browser.post('/v1/merchant/sites', {
    allowedOrigins: origins,
    defaultLocale: 'cs',
  });
  expect(response.status).toBe(201);
  return (await response.json()) as { id: string; siteKey: string };
}

describe('sign-up', () => {
  it('needs a confirmed e-mail before the first sign-in, then signs in with the link', async () => {
    const browser = new Browser();
    const email = `jana-${unique()}@kola.example`;
    await browser.post('/api/auth/sign-up/email', {
      name: 'Jana',
      email,
      password: PASSWORD,
      locale: 'en',
    });
    expect((await browser.get('/v1/merchant/me')).status).toBe(401);
    const early = await browser.post('/api/auth/sign-in/email', { email, password: PASSWORD });
    expect(early.status).toBe(403);
    const link = await linkFor(email, /Confirm your e-mail/);
    expect((await browser.get(link)).status).toBe(302);
    const me = await browser.get('/v1/merchant/me');
    expect(await me.json()).toMatchObject({
      user: { email, name: 'Jana', locale: 'en' },
      organization: null,
    });
  });

  it('refuses short passwords and keeps an unknown language as Czech', async () => {
    const browser = new Browser();
    const short = await browser.post('/api/auth/sign-up/email', {
      name: 'X',
      email: `x-${unique()}@kola.example`,
      password: 'short',
    });
    expect(short.status).toBe(400);
    const { browser: other } = await newMerchant({ locale: 'de' });
    expect(await (await other.get('/v1/merchant/me')).json()).toMatchObject({
      user: { locale: 'cs' },
    });
  });

  it('limits failed sign-ins per client IP, whatever header the client sends', async () => {
    const { email } = await newMerchant();
    const browser = new Browser();
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const response = await browser.request(
        'POST',
        '/api/auth/sign-in/email',
        { email, password: 'wrong password!' },
        { headers: { 'x-eshop-client-ip': `192.0.2.${i}` } },
      );
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe('a new shop', () => {
  it('gets a trial tenant with its organisation, and only one per owner', async () => {
    const { browser, organizationId } = await newShop();
    expect(await (await browser.get('/v1/merchant/me')).json()).toMatchObject({
      organization: {
        id: organizationId,
        name: 'Kola Novák',
        role: 'owner',
        tenant: { plan: 'trial', status: 'active', monthlyBudgetUsd: 2 },
      },
    });
    const second = await browser.post('/api/auth/organization/create', {
      name: 'Second shop',
      slug: `second-${unique()}`,
    });
    expect(second.status).toBe(403);
  });

  it('cannot use the merchant API before it has a shop', async () => {
    const { browser } = await newMerchant();
    const response = await browser.get('/v1/merchant/sites');
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe('no_organization');
  });

  it('goes from a site to a working chat session', async () => {
    const { browser } = await newShop();
    const site = await newSite(browser, ['https://Kola.example/', 'http://127.0.0.1:5173']);
    expect(site.siteKey).toMatch(/^pk_live_/);
    const detail = await (await browser.get(`/v1/merchant/sites/${site.id}`)).json();
    expect(detail).toMatchObject({
      allowedOrigins: [SHOP_ORIGIN, 'http://127.0.0.1:5173'],
      capabilities: ['products', 'pages'],
      settings: { shopUrl: SHOP_ORIGIN, tone: 'neutral', topics: [] },
      hasSiteSecret: false,
    });
    const embed = await (await browser.get(`/v1/merchant/sites/${site.id}/embed`)).json();
    expect(embed).toEqual({
      scriptTag: `<script src="https://cdn.chat.example/widget.js" data-site-key="${site.siteKey}" data-api-url="https://api.chat.example" async></script>`,
      csp: {
        scriptSrc: ['https://cdn.chat.example', 'https://challenges.cloudflare.com'],
        connectSrc: ['https://api.chat.example'],
        imgSrc: ["'self'"],
        frameSrc: ['https://challenges.cloudflare.com'],
      },
    });
    const session = await api.post(
      '/v1/chat/sessions',
      { siteKey: site.siteKey },
      {
        origin: SHOP_ORIGIN,
      },
    );
    expect(session.status).toBe(201);
    expect(await session.json()).toMatchObject({ site: { shopName: 'Kola Novák', locale: 'cs' } });
  });

  it(`stops at ${MAX_SITES_PER_TENANT} sites and refuses origins with a path`, async () => {
    const { browser } = await newShop();
    const bad = await browser.post('/v1/merchant/sites', {
      allowedOrigins: ['https://kola.example/shop'],
      defaultLocale: 'cs',
    });
    expect(bad.status).toBe(400);
    for (let i = 0; i < MAX_SITES_PER_TENANT; i++) await newSite(browser);
    const over = await browser.post('/v1/merchant/sites', {
      allowedOrigins: [SHOP_ORIGIN],
      defaultLocale: 'cs',
    });
    expect(over.status).toBe(409);
  });
});

describe('site settings', () => {
  it('saves tone, topics and contacts, and the shopper sees the contacts', async () => {
    const { browser } = await newShop();
    const site = await newSite(browser);
    const saved = await browser.patch(`/v1/merchant/sites/${site.id}`, {
      defaultLocale: 'en',
      settings: {
        tone: 'friendly',
        topics: ['Care instructions', 'Size advice'],
        handover: { email: 'info@kola.example', openingHours: 'Mon–Fri 9–17' },
        privacyUrl: 'https://kola.example/privacy',
      },
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      defaultLocale: 'en',
      settings: { tone: 'friendly', topics: ['Care instructions', 'Size advice'] },
    });
    const session = await api.post(
      '/v1/chat/sessions',
      { siteKey: site.siteKey },
      {
        origin: SHOP_ORIGIN,
      },
    );
    expect(await session.json()).toMatchObject({
      site: {
        locale: 'en',
        handover: { email: 'info@kola.example', openingHours: 'Mon–Fri 9–17' },
        privacyUrl: 'https://kola.example/privacy',
      },
    });
    // Back to the defaults: the keys are removed, not stored empty.
    await browser.patch(`/v1/merchant/sites/${site.id}`, {
      settings: { tone: 'neutral', topics: [], privacyUrl: null },
    });
    const [row] = await api.database.withTenant((await tenantOf(browser)) ?? '', (tx) =>
      tx
        .select({ settings: schema.sites.settings })
        .from(schema.sites)
        .where(eq(schema.sites.id, site.id)),
    );
    expect(row?.settings).not.toHaveProperty('tone');
    expect(row?.settings).not.toHaveProperty('topics');
    expect(row?.settings).not.toHaveProperty('privacyUrl');
  });

  it('shows the site secret and push key once, and order lookups need the secret', async () => {
    const { browser } = await newShop();
    const site = await newSite(browser);
    const early = await browser.put(`/v1/merchant/sites/${site.id}/order-lookup`, {
      url: 'https://kola.example/order-lookup',
    });
    expect(early.status).toBe(409);
    const first = await browser.post(`/v1/merchant/sites/${site.id}/site-secret`, {});
    expect(first.status).toBe(201);
    expect(((await first.json()) as { secret: string }).secret.length).toBeGreaterThan(20);
    expect((await browser.post(`/v1/merchant/sites/${site.id}/site-secret`, {})).status).toBe(409);
    expect(
      (await browser.post(`/v1/merchant/sites/${site.id}/site-secret`, { replace: true })).status,
    ).toBe(201);
    const on = await browser.put(`/v1/merchant/sites/${site.id}/order-lookup`, {
      url: 'https://kola.example/order-lookup',
    });
    expect(await on.json()).toMatchObject({
      orderLookupUrl: 'https://kola.example/order-lookup',
      capabilities: expect.arrayContaining(['orders']),
      hasSiteSecret: true,
    });
    const key = await browser.post(`/v1/merchant/sites/${site.id}/api-keys`, {});
    expect(((await key.json()) as { secret: string }).secret).toMatch(/^sk_live_/);
    const detail = await (await browser.get(`/v1/merchant/sites/${site.id}`)).text();
    expect(detail).not.toContain('sk_live_');
  });
});

describe('data sources', () => {
  it('adds a feed, shows its address only, and queues a sync', async () => {
    const { browser } = await newShop();
    const site = await newSite(browser);
    const bad = await browser.post(`/v1/merchant/sites/${site.id}/sources`, {
      connectorId: 'feed',
      config: { url: 'not a url', format: 'heureka' },
      schedule: '6h',
    });
    expect(bad.status).toBe(400);
    const tooOften = await browser.post(`/v1/merchant/sites/${site.id}/sources`, {
      connectorId: 'feed',
      config: { url: 'https://kola.example/feed.xml', format: 'heureka' },
      schedule: '5m',
    });
    expect(tooOften.status).toBe(400);
    const added = await browser.post(`/v1/merchant/sites/${site.id}/sources`, {
      connectorId: 'feed',
      config: { url: 'https://kola.example/feed.xml', format: 'heureka' },
      schedule: '6h',
    });
    expect(added.status).toBe(201);
    const { id } = (await added.json()) as { id: string };
    const list = await (await browser.get(`/v1/merchant/sites/${site.id}/sources`)).json();
    expect(list).toMatchObject({
      sources: [
        {
          id,
          connectorId: 'feed',
          url: 'https://kola.example/feed.xml',
          schedule: '6h',
          lastStatus: null,
          items: 0,
        },
      ],
      waitingForIndex: 0,
    });
    const due = await api.database.listDueSources(1000);
    expect(due.map((d) => d.sourceId)).toContain(id);
    expect((await browser.post(`/v1/merchant/sites/${site.id}/sources/${id}/sync`)).status).toBe(
      202,
    );
    expect(
      (await browser.post(`/v1/merchant/sites/${site.id}/sources/src_unknown/sync`)).status,
    ).toBe(404);
  });
});

describe('conversations and usage', () => {
  it('lists conversations with feedback, newest first, and shows one', async () => {
    const { browser } = await newShop();
    const site = await newSite(browser);
    const session = await api.post(
      '/v1/chat/sessions',
      { siteKey: site.siteKey },
      {
        origin: SHOP_ORIGIN,
      },
    );
    const { token } = (await session.json()) as { token: string };
    const answer = await api.post(
      '/v1/chat/messages',
      { text: 'Máte helmy?' },
      {
        origin: SHOP_ORIGIN,
        token,
      },
    );
    const body = await answer.text();
    const messageId = /"messageId":"(msg_[^"]+)"/.exec(body)?.[1] ?? '';
    await api.post(
      `/v1/chat/messages/${messageId}/feedback`,
      { feedback: 'down' },
      {
        origin: SHOP_ORIGIN,
        token,
      },
    );

    const all = await (await browser.get('/v1/merchant/conversations')).json();
    expect(all).toMatchObject({
      conversations: [
        {
          siteId: site.id,
          firstQuestion: 'Máte helmy?',
          messages: 2,
          feedbackUp: 0,
          feedbackDown: 1,
          verifiedCustomer: false,
        },
      ],
      next: null,
    });
    const id = (all as { conversations: { id: string }[] }).conversations[0]?.id;
    const up = await (await browser.get('/v1/merchant/conversations?feedback=up')).json();
    expect(up).toMatchObject({ conversations: [] });
    const one = await (await browser.get(`/v1/merchant/conversations/${id}`)).json();
    expect(one).toMatchObject({
      messageList: [
        { role: 'user', content: 'Máte helmy?', feedback: null },
        { role: 'assistant', status: 'complete', feedback: 'down' },
      ],
    });
    const usage = await (await browser.get('/v1/merchant/usage')).json();
    expect(usage).toMatchObject({
      month: { budgetUsd: 2, spentUsd: expect.any(Number) },
      days: [{ conversations: 1, answers: 1 }],
    });
  });

  it('pages through conversations', async () => {
    const { browser } = await newShop();
    const site = await newSite(browser);
    for (let i = 0; i < 3; i++) {
      const session = await api.post(
        '/v1/chat/sessions',
        { siteKey: site.siteKey },
        {
          origin: SHOP_ORIGIN,
        },
      );
      const { token } = (await session.json()) as { token: string };
      await (
        await api.post(
          '/v1/chat/messages',
          { text: `Otázka ${i}` },
          {
            origin: SHOP_ORIGIN,
            token,
          },
        )
      ).text();
    }
    const first = (await (await browser.get('/v1/merchant/conversations?limit=2')).json()) as {
      conversations: { firstQuestion: string }[];
      next: string;
    };
    expect(first.conversations.map((c) => c.firstQuestion)).toEqual(['Otázka 2', 'Otázka 1']);
    const second = (await (
      await browser.get(
        `/v1/merchant/conversations?limit=2&before=${encodeURIComponent(first.next)}`,
      )
    ).json()) as { conversations: { firstQuestion: string }[]; next: string | null };
    expect(second.conversations.map((c) => c.firstQuestion)).toEqual(['Otázka 0']);
    expect(second.next).toBeNull();
  });
});

describe('access', () => {
  it('keeps each shop to its own sites and conversations', async () => {
    const a = await newShop('Shop A');
    const b = await newShop('Shop B');
    const site = await newSite(a.browser);
    for (const path of [
      `/v1/merchant/sites/${site.id}`,
      `/v1/merchant/sites/${site.id}/embed`,
      `/v1/merchant/sites/${site.id}/sources`,
    ]) {
      expect((await b.browser.get(path)).status).toBe(404);
    }
    expect(
      (await b.browser.patch(`/v1/merchant/sites/${site.id}`, { defaultLocale: 'en' })).status,
    ).toBe(404);
    expect((await b.browser.post(`/v1/merchant/sites/${site.id}/site-secret`, {})).status).toBe(
      404,
    );
    expect(await (await b.browser.get('/v1/merchant/sites')).json()).toEqual({ sites: [] });
    // Another organisation cannot be made active without membership (Better Auth then clears it).
    const hijack = await b.browser.post('/api/auth/organization/set-active', {
      organizationId: a.organizationId,
    });
    expect(hijack.status).toBe(403);
    expect((await b.browser.get('/v1/merchant/sites')).status).toBe(409);
    await b.browser.post('/api/auth/organization/set-active', { organizationId: b.organizationId });
    expect(await (await b.browser.get('/v1/merchant/me')).json()).toMatchObject({
      organization: { name: 'Shop B' },
    });
  });

  it('lets members look but not change, and removed members lose access at once', async () => {
    const shop = await newShop();
    const site = await newSite(shop.browser);
    const { browser: member } = await newMerchant();
    const meBefore = (await (await member.get('/v1/merchant/me')).json()) as {
      user: { id: string };
    };
    const [row] = await authDatabase.db
      .insert(authDatabase.schema.member)
      .values({
        id: `mem_${unique()}`,
        organizationId: shop.organizationId,
        userId: meBefore.user.id,
        role: 'member',
        createdAt: new Date(),
      })
      .returning();
    const active = await member.post('/api/auth/organization/set-active', {
      organizationId: shop.organizationId,
    });
    expect(active.status).toBe(200);
    expect((await member.get(`/v1/merchant/sites/${site.id}`)).status).toBe(200);
    const change = await member.patch(`/v1/merchant/sites/${site.id}`, { defaultLocale: 'en' });
    expect(change.status).toBe(403);
    expect(await errorCode(change)).toBe('forbidden');

    await authDatabase.db
      .delete(authDatabase.schema.member)
      .where(eq(authDatabase.schema.member.id, row?.id ?? ''));
    expect((await member.get(`/v1/merchant/sites/${site.id}`)).status).toBe(409);
  });

  it('accepts changes only from the dashboard origin', async () => {
    const { browser } = await newShop();
    for (const origin of [null, 'https://evil.example']) {
      const response = await browser.post(
        '/v1/merchant/sites',
        { allowedOrigins: [SHOP_ORIGIN], defaultLocale: 'cs' },
        { origin },
      );
      expect(response.status).toBe(403);
    }
    for (const path of ['/api/auth/sign-out', '/api/auth/organization/update']) {
      const response = await browser.post(
        path,
        { data: { name: 'x' } },
        {
          origin: 'https://evil.example',
        },
      );
      expect(response.status).toBe(403);
    }
  });
});

async function tenantOf(browser: Browser): Promise<string | undefined> {
  const me = (await (await browser.get('/v1/merchant/me')).json()) as {
    organization: { id: string } | null;
  };
  return me.organization
    ? (await api.database.resolveMerchantTenant(me.organization.id))?.tenantId
    : undefined;
}

describe('retention and deletion (ADR 0014)', () => {
  async function addPerson(shop: { organizationId: string }, role: 'admin' | 'member') {
    const { browser } = await newMerchant();
    const me = (await (await browser.get('/v1/merchant/me')).json()) as { user: { id: string } };
    await authDatabase.db.insert(authDatabase.schema.member).values({
      id: `mem_${unique()}`,
      organizationId: shop.organizationId,
      userId: me.user.id,
      role,
      createdAt: new Date(),
    });
    await browser.post('/api/auth/organization/set-active', {
      organizationId: shop.organizationId,
    });
    return browser;
  }

  async function chat(siteKey: string, text: string) {
    const session = await api.post('/v1/chat/sessions', { siteKey }, { origin: SHOP_ORIGIN });
    if (session.status !== 201) return session;
    const { token } = (await session.json()) as { token: string };
    await (await api.post('/v1/chat/messages', { text }, { origin: SHOP_ORIGIN, token })).text();
    return session;
  }

  const tenantOf = async (browser: Browser) =>
    (
      (await (await browser.get('/v1/merchant/me')).json()) as {
        organization: {
          tenant: { status: string; retentionDays: number; deleteAfter: string | null };
        };
      }
    ).organization.tenant;

  it('lets owners and admins shorten retention to 30–180 days, and members only look', async () => {
    const shop = await newShop();
    expect(await tenantOf(shop.browser)).toMatchObject({ retentionDays: 180, deleteAfter: null });
    const saved = await shop.browser.put('/v1/merchant/retention', { days: 30 });
    expect(await saved.json()).toEqual({ retentionDays: 30 });
    expect((await tenantOf(shop.browser)).retentionDays).toBe(30);
    for (const days of [29, 181, 90.5]) {
      expect((await shop.browser.put('/v1/merchant/retention', { days })).status).toBe(400);
    }
    const admin = await addPerson(shop, 'admin');
    expect((await admin.put('/v1/merchant/retention', { days: 90 })).status).toBe(200);
    const member = await addPerson(shop, 'member');
    expect((await member.put('/v1/merchant/retention', { days: 60 })).status).toBe(403);
    expect((await tenantOf(shop.browser)).retentionDays).toBe(90);
  });

  it('deletes one conversation on request, and only in its own shop', async () => {
    const shop = await newShop();
    const other = await newShop();
    const site = await newSite(shop.browser);
    await chat(site.siteKey, 'Smažte mě prosím');
    const list = (await (await shop.browser.get('/v1/merchant/conversations')).json()) as {
      conversations: { id: string }[];
    };
    const id = list.conversations[0]?.id ?? '';
    expect(id).toMatch(/^conv_/);

    const foreign = await other.browser.request('DELETE', `/v1/merchant/conversations/${id}`);
    expect(foreign.status).toBe(404);
    const member = await addPerson(shop, 'member');
    expect((await member.request('DELETE', `/v1/merchant/conversations/${id}`)).status).toBe(403);
    expect((await shop.browser.request('DELETE', `/v1/merchant/conversations/${id}`)).status).toBe(
      204,
    );
    expect((await shop.browser.get(`/v1/merchant/conversations/${id}`)).status).toBe(404);
    expect((await shop.browser.request('DELETE', `/v1/merchant/conversations/${id}`)).status).toBe(
      404,
    );
  });

  it('closes a deleted shop at once, lets the owner undo it, and no one else', async () => {
    const shop = await newShop('Kola Konec');
    const site = await newSite(shop.browser);
    const admin = await addPerson(shop, 'admin');

    expect((await admin.post('/v1/merchant/deletion', { confirmName: 'Kola Konec' })).status).toBe(
      403,
    );
    const wrong = await shop.browser.post('/v1/merchant/deletion', { confirmName: 'Kola' });
    expect(wrong.status).toBe(400);
    const deleted = await shop.browser.post('/v1/merchant/deletion', {
      confirmName: ' Kola Konec ',
    });
    expect(deleted.status).toBe(200);
    const { deleteAfter } = (await deleted.json()) as { deleteAfter: string };
    const days = (Date.parse(deleteAfter) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThanOrEqual(14);

    expect(await tenantOf(shop.browser)).toMatchObject({ status: 'closed', deleteAfter });
    const sites = await shop.browser.get('/v1/merchant/sites');
    expect(sites.status).toBe(403);
    expect(await errorCode(sites)).toBe('shop_inactive');
    expect((await chat(site.siteKey, 'Haló')).status).toBe(403);
    // A second request does not move the date.
    expect(
      (await shop.browser.post('/v1/merchant/deletion', { confirmName: 'Kola Konec' })).status,
    ).toBe(403);

    expect((await admin.request('DELETE', '/v1/merchant/deletion')).status).toBe(403);
    expect((await shop.browser.request('DELETE', '/v1/merchant/deletion')).status).toBe(204);
    expect(await tenantOf(shop.browser)).toMatchObject({ status: 'active', deleteAfter: null });
    expect((await shop.browser.get('/v1/merchant/sites')).status).toBe(200);
    expect((await chat(site.siteKey, 'Haló')).status).toBe(201);
    expect((await shop.browser.request('DELETE', '/v1/merchant/deletion')).status).toBe(404);
  });
});
