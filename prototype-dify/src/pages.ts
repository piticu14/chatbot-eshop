import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { decodeHTML } from 'entities';
import { z } from 'zod';
import { CHUNK_SEPARATOR, SITE_URL } from './config.ts';
import { assertShopUrl, docLanguage, type SyncDoc } from './doc.ts';

/**
 * Policy pages → Markdown (guide A-03). A small converter for the shop's own simple HTML (headings,
 * paragraphs, lists, tables, links, bold), not a general HTML parser: nested lists are flattened.
 * Only <main> is used, so navigation and footer do not end up in every chunk.
 */
const PageEntrySchema = z.object({
  id: z.string().min(1),
  file: z.string().min(1),
  path: z.string().startsWith('/'),
  title: z.string().min(1),
  language: z.string().min(2),
});
export type PageEntry = z.infer<typeof PageEntrySchema>;

const LABELS: Record<string, string> = { cs: 'Stránka', en: 'Page' };

function inline(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function table(html: string): string {
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) =>
    [...(r[1] ?? '').matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) =>
      inline(c[1] ?? '').replace(/\|/g, '\\|'),
    ),
  );
  const [header, ...body] = rows;
  if (!header) return '';
  return [header, header.map(() => '---'), ...body].map((r) => `| ${r.join(' | ')} |`).join('\n');
}

export function htmlToMarkdown(html: string, pageUrl: string): string {
  const main =
    /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html)?.[1] ??
    /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html)?.[1] ??
    html;
  const md = main
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(
      /<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi,
      (_, href: string, text: string) => {
        const abs = new URL(decodeHTML(href), pageUrl).href;
        return `[${inline(text)}](${abs})`;
      },
    )
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_, t: string) => `\n\n${table(t)}\n\n`)
    .replace(/<(ul|ol)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, tag: string, body: string) => {
      const items = [...body.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)];
      const lines = items.map(
        (m, i) => `${tag.toLowerCase() === 'ol' ? `${i + 1}.` : '-'} ${inline(m[1] ?? '')}`,
      );
      return `\n\n${lines.join('\n')}\n\n`;
    })
    .replace(
      /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
      (_, n: string, t: string) => `\n\n${'#'.repeat(Number(n))} ${inline(t)}\n\n`,
    )
    .replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, (_, t: string) => `\n\n${inline(t)}\n\n`)
    .replace(/<[^>]*>/g, '');
  return decodeHTML(md)
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * One chunk per `##` section, each starting with the page title and its link, so a retrieved chunk
 * stands on its own. The page's `#` heading is replaced by the title.
 */
export function pageDoc(entry: PageEntry, html: string, siteUrl = SITE_URL): SyncDoc {
  const url = new URL(entry.path, siteUrl).href;
  assertShopUrl(url, `page ${entry.id}`);
  const md = htmlToMarkdown(html, url)
    .replace(/^# .*$/m, '')
    .trim();
  const header = `# ${entry.title}\n${LABELS[entry.language.slice(0, 2)] ?? 'Page'}: ${url}`;
  const sections = md
    .split(/^(?=## )/m)
    .map((s) => s.trim())
    .filter(Boolean);
  const chunks = (sections.length ? sections : ['']).map((s) => (s ? `${header}\n\n${s}` : header));
  return {
    externalId: entry.id,
    name: entry.title,
    text: chunks.join(CHUNK_SEPARATOR),
    docLanguage: docLanguage(entry.language),
  };
}

export async function loadPages(pagesJson: string, siteUrl = SITE_URL): Promise<SyncDoc[]> {
  const entries = z.array(PageEntrySchema).parse(JSON.parse(await readFile(pagesJson, 'utf8')));
  const base = dirname(pagesJson);
  return Promise.all(
    entries.map(async (e) => pageDoc(e, await readFile(join(base, e.file), 'utf8'), siteUrl)),
  );
}
