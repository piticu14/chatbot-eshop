import { Hono } from 'hono';

/** Builds the app without listening, so tests can call `app.request()`. Chat routes come in B-03. */
export function createApp() {
  const app = new Hono();
  app.get('/healthz', (c) => c.json({ status: 'ok' }));
  return app;
}
