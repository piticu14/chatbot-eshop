import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';

describe('api', () => {
  it('reports healthy', async () => {
    const res = await createApp().request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('listens on loopback port 8787 by default', () => {
    expect(loadConfig({})).toEqual({ API_HOST: '127.0.0.1', API_PORT: 8787 });
  });

  it('rejects an invalid port', () => {
    expect(() => loadConfig({ API_PORT: 'abc' })).toThrow();
  });
});
