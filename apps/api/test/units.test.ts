import type { Context } from 'hono';
import { describe, expect, it } from 'vitest';
import { clientIp, rateLimitKey } from '../src/client-ip.ts';
import { loadConfig } from '../src/config.ts';
import { logError } from '../src/errors.ts';
import { createVisitorTokens } from '../src/visitor-token.ts';
import { logs, newKeys } from './harness.ts';

describe('loadConfig', () => {
  const env = {
    DATABASE_URL: 'postgres://u:p@localhost/db',
    REDIS_URL: 'redis://localhost',
    JWT_PRIVATE_KEY: 'QUJD',
    JWT_PUBLIC_KEY: 'QUJD',
    SECRETS_ENCRYPTION_KEY: 'QUJD',
    ANSWER_MODEL: 'fake',
  };

  it('uses loopback and the approved limits by default', () => {
    expect(loadConfig(env)).toMatchObject({
      API_HOST: '127.0.0.1',
      API_PORT: 8787,
      TRUSTED_PROXY_HOPS: 0,
      RATE_LIMIT_SESSIONS_PER_IP: 20,
      RATE_LIMIT_MESSAGES_PER_VISITOR: 10,
      RATE_LIMIT_MESSAGES_PER_IP: 30,
      RATE_LIMIT_MESSAGES_PER_TENANT: 300,
      RATE_LIMIT_ORDER_LOOKUPS_PER_VISITOR_HOUR: 5,
      RATE_LIMIT_ORDER_LOOKUPS_PER_SITE_HOUR: 50,
      ORDER_LOOKUP_ALLOW_PRIVATE_HOSTS: [],
    });
  });

  it('never lets production order lookups reach private addresses', () => {
    const local = { ...env, ORDER_LOOKUP_ALLOW_PRIVATE_HOSTS: '127.0.0.1:5173' };
    expect(loadConfig(local).ORDER_LOOKUP_ALLOW_PRIVATE_HOSTS).toEqual(['127.0.0.1:5173']);
    expect(() => loadConfig({ ...local, NODE_ENV: 'production' })).toThrow(
      'ORDER_LOOKUP_ALLOW_PRIVATE_HOSTS',
    );
  });

  it('keeps merchant sign-in safe in production (B-12)', () => {
    const auth = {
      ...env,
      DATABASE_AUTH_URL: 'postgres://a:b@127.0.0.1/x',
      BETTER_AUTH_SECRET: 'x'.repeat(32),
    };
    expect(() => loadConfig({ ...env, BETTER_AUTH_SECRET: 'x'.repeat(32) })).toThrow(
      'DATABASE_AUTH_URL',
    );
    expect(loadConfig(auth).AUTH_RATE_LIMIT_FACTOR).toBe(1);
    const prod = { ...auth, NODE_ENV: 'production', BETTER_AUTH_URL: 'https://dash.example' };
    expect(loadConfig(prod).BETTER_AUTH_URL).toBe('https://dash.example');
    expect(() => loadConfig({ ...prod, BETTER_AUTH_URL: 'http://dash.example' })).toThrow(
      'BETTER_AUTH_URL',
    );
    expect(() => loadConfig({ ...prod, AUTH_RATE_LIMIT_FACTOR: '1000' })).toThrow(
      'AUTH_RATE_LIMIT_FACTOR',
    );
  });

  it('never serves the fake model unless asked to', () => {
    expect(() => loadConfig({ ...env, ANSWER_MODEL: undefined })).toThrow('ANSWER_MODEL');
  });

  it('names the wrong variable without showing its value', () => {
    const load = () => loadConfig({ ...env, JWT_PRIVATE_KEY: 'not base64!' });
    expect(load).toThrow('JWT_PRIVATE_KEY');
    expect(load).not.toThrow('not base64!');
  });
});

describe('createVisitorTokens', () => {
  it('refuses keys from different pairs', async () => {
    const keys = { privateKey: newKeys().privateKey, publicKey: newKeys().publicKey };
    await expect(createVisitorTokens(keys)).rejects.toThrow('do not belong together');
  });
});

describe('clientIp', () => {
  const context = (forwarded?: string) =>
    ({
      env: {
        incoming: { socket: { remoteAddress: '10.0.0.1', remotePort: 1, remoteFamily: 'IPv4' } },
      },
      req: { header: () => forwarded },
    }) as unknown as Context;

  it('ignores X-Forwarded-For without a trusted proxy', () => {
    expect(clientIp(context('1.1.1.1'), 0)).toBe('10.0.0.1');
  });

  it('takes the entry our proxy added, not one the client forged', () => {
    expect(clientIp(context('6.6.6.6, 203.0.113.9'), 1)).toBe('203.0.113.9');
    expect(clientIp(context('6.6.6.6, 203.0.113.9, 10.0.0.5'), 2)).toBe('203.0.113.9');
  });

  it('falls back to the connection when the header is missing or invalid', () => {
    expect(clientIp(context(), 1)).toBe('10.0.0.1');
    expect(clientIp(context('not-an-ip'), 1)).toBe('10.0.0.1');
  });
});

describe('rateLimitKey', () => {
  it.each([
    ['203.0.113.9', '203.0.113.9'],
    ['::ffff:203.0.113.9', '203.0.113.9'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'],
    ['2001:0DB8:0001:0002::1', '2001:db8:1:2'],
    ['2001:db8::1', '2001:db8:0:0'],
    ['::1', '0:0:0:0'],
  ])('%s → %s', (address, key) => {
    expect(rateLimitKey(address)).toBe(key);
  });
});

describe('logError', () => {
  it('logs error types and codes, never messages', () => {
    logs.reset();
    const cause = Object.assign(new Error('params: jan@example.cz'), { code: '23505' });
    logError('POST /x', new Error('Failed query … jan@example.cz', { cause }));
    expect(logs.entries).toEqual([
      expect.objectContaining({ level: 'error', msg: 'POST /x', error: 'Error < Error(23505)' }),
    ]);
    expect(JSON.stringify(logs.entries)).not.toContain('jan@');
  });
});
