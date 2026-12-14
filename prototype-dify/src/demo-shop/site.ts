import { normalize, sep } from 'node:path';

/**
 * A-05: the demo shop's static pages (`evals/fixtures/demo-shop/site/`) served with the Dify embed
 * snippet added on the fly, so the evaluation fixtures stay untouched. Track A only: one shop.
 */

/** Dify site codes (the embed token) are short alphanumeric strings; anything else is refused. */
const TOKEN = /^[A-Za-z0-9]{8,64}$/;

/**
 * Where the browser loads Dify from. Through `tailscale serve` (iPhone test) the page is on
 * `https://<machine>.<tailnet>.ts.net` and Dify on port 8443 of the same name (EMBED.md);
 * same host, so the iframe is same-site for Safari. Otherwise the local Dify URL.
 */
export function difyBaseUrl(host: string | undefined, localUrl: string): string {
  const name = (host ?? '').replace(/:\d+$/, '').toLowerCase();
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(name)) return `https://${name}:8443`;
  return localUrl.replace(/\/+$/, '');
}

/** The snippet Dify 1.21.0 shows under Publish → Embed (app-card-utils.ts), shop colour. */
export function embedSnippet(token: string, baseUrl: string): string {
  if (!TOKEN.test(token)) throw new Error('DIFY_EMBED_TOKEN does not look like a Dify embed token');
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error(`bad Dify URL ${baseUrl}`);
  const base = url.origin;
  return `<!-- Dify embed (Track A, A-05) -->
<script>
 window.difyChatbotConfig = {
  token: '${token}',
  baseUrl: '${base}',
  inputs: {},
  systemVariables: {},
  userVariables: {},
 }
</script>
<script src="${base}/embed.min.js" id="${token}" defer></script>
<style>
  #dify-chatbot-bubble-button {
    background-color: #2F6B3A !important;
  }
  #dify-chatbot-bubble-window {
    width: 24rem !important;
    height: 40rem !important;
  }
</style>
`;
}

export function injectEmbed(html: string, snippet: string): string {
  const at = html.lastIndexOf('</body>');
  if (at < 0) throw new Error('page has no </body>');
  return `${html.slice(0, at)}${snippet}${html.slice(at)}`;
}

/**
 * Maps a URL path to a file under the site root, or undefined. Clean URLs as on the real shop:
 * `/` → index.html, `/doprava` → doprava.html, `/en/shipping` → en/shipping.html; also
 * robots.txt and sitemap.xml. No traversal, no hidden files, no other extensions.
 */
export function routeFile(pathname: string): string | undefined {
  let path: string;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (path === '/' || path === '') return 'index.html';
  if (path === '/robots.txt' || path === '/sitemap.xml') return path.slice(1);
  const clean = path.replace(/\/+$/, '').replace(/\.html$/, '');
  if (!/^(\/[a-z0-9][a-z0-9-]*){1,2}$/.test(clean)) return undefined;
  const file = normalize(`${clean.slice(1)}.html`);
  if (file.startsWith('..') || file.includes(`..${sep}`)) return undefined;
  return file;
}

export function contentType(file: string): string {
  if (file.endsWith('.html')) return 'text/html; charset=utf-8';
  if (file.endsWith('.xml')) return 'application/xml; charset=utf-8';
  return 'text/plain; charset=utf-8';
}
