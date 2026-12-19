import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApi, RequestError } from '../src/api.ts';

/** B-10: the widget sends the shop's signed customer and falls back to an anonymous session. */

const customer = { id: 'cust-1001', issuedAt: 1766000000, signature: 'a'.repeat(64) };
const session = { token: 't', expiresAt: '2026-12-19T12:00:00Z', site: {} };

function stubFetch(answers: Response[]) {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: URL, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      const next = answers.shift();
      if (!next) throw new Error('no answer left');
      return next;
    }),
  );
  return bodies;
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('createSession with a customer', () => {
  it('sends the signed customer', async () => {
    const bodies = stubFetch([json(201, session)]);
    await createApi('https://api.example', 'pk_live_x', customer).createSession();
    expect(bodies).toEqual([{ siteKey: 'pk_live_x', customer }]);
  });

  it('starts an anonymous session when the signature is refused, and stays anonymous', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const refused = { error: { code: 'customer_not_verified', message: 'x' } };
    const bodies = stubFetch([json(403, refused), json(201, session), json(201, session)]);
    const api = createApi('https://api.example', 'pk_live_x', customer);
    await expect(api.createSession()).resolves.toMatchObject({ token: 't' });
    await api.createSession();
    expect(bodies).toEqual([
      { siteKey: 'pk_live_x', customer },
      { siteKey: 'pk_live_x' },
      { siteKey: 'pk_live_x' },
    ]);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('does not retry other errors', async () => {
    const bodies = stubFetch([json(403, { error: { code: 'origin_not_allowed', message: 'x' } })]);
    const api = createApi('https://api.example', 'pk_live_x', customer);
    await expect(api.createSession()).rejects.toBeInstanceOf(RequestError);
    expect(bodies).toHaveLength(1);
  });
});
