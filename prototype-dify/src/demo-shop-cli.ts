import { readFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  contentType,
  difyBaseUrl,
  embedSnippet,
  injectEmbed,
  routeFile,
} from './demo-shop/site.ts';
import { env } from './env.ts';

/**
 * pnpm --filter prototype-dify demo-shop [--port 4000]
 * Serves the demo shop with the Dify chat bubble on http://127.0.0.1:<port> (loopback only).
 * For the iPhone test, `tailscale serve` on Windows publishes it to the owner's tailnet (EMBED.md).
 */
const SITE = fileURLToPath(new URL('../../evals/fixtures/demo-shop/site/', import.meta.url));

const { values: args } = parseArgs({ options: { port: { type: 'string', default: '4000' } } });

const token = env('DIFY_EMBED_TOKEN');
const localDify = process.env.DIFY_WEB_URL || 'http://127.0.0.1:8080';
embedSnippet(token, localDify); // fail fast on a malformed token

/** `tailscale serve` may pass the tailnet name as X-Forwarded-Host instead of Host. */
function pageHost(h: IncomingHttpHeaders): string | undefined {
  const fwd = h['x-forwarded-host'];
  return (Array.isArray(fwd) ? fwd[0] : fwd) ?? h.host;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const file = req.method === 'GET' || req.method === 'HEAD' ? routeFile(url.pathname) : undefined;
  let body: Buffer | string | undefined;
  if (file) {
    try {
      body = await readFile(`${SITE}${file}`);
    } catch {
      body = undefined;
    }
  }
  if (!file || body === undefined) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
    console.log(`404 ${url.pathname}`);
    return;
  }
  if (file.endsWith('.html')) {
    body = injectEmbed(
      body.toString('utf8'),
      embedSnippet(token, difyBaseUrl(pageHost(req.headers), localDify)),
    );
  }
  res.writeHead(200, { 'Content-Type': contentType(file), 'Cache-Control': 'no-store' });
  res.end(req.method === 'HEAD' ? undefined : body);
  console.log(`200 ${url.pathname} (host ${pageHost(req.headers) ?? '-'})`);
});

const port = Number(args.port);
server.listen(port, '127.0.0.1', () => {
  console.log(
    `demo shop: http://127.0.0.1:${port}/  (Dify: ${localDify}; *.ts.net hosts use :8443)`,
  );
});
