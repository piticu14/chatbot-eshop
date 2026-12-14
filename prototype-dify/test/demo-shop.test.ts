import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  contentType,
  difyBaseUrl,
  embedSnippet,
  injectEmbed,
  routeFile,
} from '../src/demo-shop/site.ts';

const TOKEN = 'AbCdEf1234567890';

describe('routeFile', () => {
  it.each([
    ['/', 'index.html'],
    ['/doprava', 'doprava.html'],
    ['/doprava/', 'doprava.html'],
    ['/doprava.html', 'doprava.html'],
    ['/en/shipping', 'en/shipping.html'],
    ['/robots.txt', 'robots.txt'],
    ['/sitemap.xml', 'sitemap.xml'],
  ])('%s → %s', (path, file) => {
    expect(routeFile(path)).toBe(file);
  });

  it.each([
    '/../package.json',
    '/%2e%2e/secret',
    '/..%2f..%2fetc/passwd',
    '/.env',
    '/a/b/c',
    '/Doprava',
    '/p/trailco-trail-x?x',
    '/%E0%A4%A',
  ])('refuses %s', (path) => {
    expect(routeFile(path)).toBeUndefined();
  });

  it('serves every page of the fixture site', () => {
    const sitemap = readFileSync(
      new URL('../../evals/fixtures/demo-shop/site/sitemap.xml', import.meta.url),
      'utf8',
    );
    const paths = [...sitemap.matchAll(/<loc>https:\/\/demo-shop\.example([^<]*)<\/loc>/g)].map(
      (m) => m[1] || '/',
    );
    expect(paths.length).toBeGreaterThan(10);
    for (const p of paths) expect(routeFile(p), p).toBeDefined();
  });
});

describe('difyBaseUrl', () => {
  it('uses the local Dify unless the page came through the tailnet', () => {
    expect(difyBaseUrl('127.0.0.1:4000', 'http://127.0.0.1:8080/')).toBe('http://127.0.0.1:8080');
    expect(difyBaseUrl(undefined, 'http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
    expect(difyBaseUrl('pc.tail1234.ts.net', 'http://127.0.0.1:8080')).toBe(
      'https://pc.tail1234.ts.net:8443',
    );
    expect(difyBaseUrl('PC.tail1234.ts.net:443', 'http://x')).toBe(
      'https://pc.tail1234.ts.net:8443',
    );
  });

  it('does not trust look-alike hosts', () => {
    expect(difyBaseUrl('evil.example/x.ts.net', 'http://127.0.0.1:8080')).toBe(
      'http://127.0.0.1:8080',
    );
    expect(difyBaseUrl('ts.net.evil.example', 'http://127.0.0.1:8080')).toBe(
      'http://127.0.0.1:8080',
    );
  });
});

describe('embedSnippet', () => {
  const s = embedSnippet(TOKEN, 'http://127.0.0.1:8080/');

  it('is the Dify 1.21.0 embed: config before the script, script from Dify', () => {
    expect(s).toContain(`token: '${TOKEN}'`);
    expect(s).toContain("baseUrl: 'http://127.0.0.1:8080'");
    expect(s).toContain(`<script src="http://127.0.0.1:8080/embed.min.js" id="${TOKEN}" defer>`);
    expect(s.indexOf('difyChatbotConfig')).toBeLessThan(s.indexOf('embed.min.js'));
  });

  it('refuses tokens and URLs that could break out of the script', () => {
    expect(() => embedSnippet("abc'};alert(1)//", 'http://127.0.0.1:8080')).toThrow(/embed token/);
    expect(() => embedSnippet('', 'http://127.0.0.1:8080')).toThrow(/embed token/);
    expect(() => embedSnippet(TOKEN, 'javascript:alert(1)')).toThrow(/bad Dify URL/);
  });
});

describe('injectEmbed', () => {
  it('adds the snippet right before the last </body>', () => {
    expect(injectEmbed('<html><body><p>x</p></body></html>', '<s/>')).toBe(
      '<html><body><p>x</p><s/></body></html>',
    );
    expect(() => injectEmbed('<p>no body</p>', '<s/>')).toThrow();
  });

  it('works on the fixture home page', () => {
    const html = readFileSync(
      new URL('../../evals/fixtures/demo-shop/site/index.html', import.meta.url),
      'utf8',
    );
    const out = injectEmbed(html, embedSnippet(TOKEN, 'http://127.0.0.1:8080'));
    expect(out).toMatch(/embed\.min\.js[\s\S]*<\/body>\s*<\/html>\s*$/);
  });
});

it('content types', () => {
  expect(contentType('a.html')).toMatch(/text\/html/);
  expect(contentType('sitemap.xml')).toMatch(/xml/);
});
