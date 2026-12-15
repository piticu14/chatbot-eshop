import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { normalizeWhitespace } from '../feed/text.ts';

/** The little of the DOM used here. The full DOM types would leak into every Node package. */
interface HtmlNode {
  nodeType: number;
  textContent: string | null;
  childNodes: Iterable<HtmlNode>;
}
interface HtmlElement extends HtmlNode {
  tagName: string;
  children: Iterable<HtmlElement>;
  getAttribute(name: string): string | null;
  querySelector(selector: string): HtmlElement | null;
  querySelectorAll(selector: string): Iterable<HtmlElement>;
}
interface HtmlDocument extends HtmlElement {
  documentElement: HtmlElement | null;
  body: HtmlElement | null;
}
const parseDocument = (html: string) => parseHTML(html).document as unknown as HtmlDocument;

export interface ExtractedPage {
  title: string | undefined;
  /** Markdown: headings, lists, tables and links. */
  text: string;
  language: string | undefined;
}

/** A main section with less text than this is probably not the content. */
const MIN_MAIN_TEXT = 100;
const IGNORED = new Set(
  'SCRIPT STYLE NOSCRIPT TEMPLATE NAV ASIDE SVG IFRAME OBJECT CANVAS VIDEO AUDIO INPUT SELECT TEXTAREA FOOTER'.split(
    ' ',
  ),
);
const BLOCKS = new Set(
  'P DIV SECTION ARTICLE MAIN HEADER FORM FIGURE FIGCAPTION BLOCKQUOTE ADDRESS DETAILS SUMMARY DL DT DD PRE HR FIELDSET BUTTON'.split(
    ' ',
  ),
);

export function decodeHtml(bytes: Uint8Array, contentType: string | undefined): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
  const label =
    /charset\s*=\s*["']?([\w-]+)/i.exec(contentType ?? '')?.[1] ??
    /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ??
    'utf-8';
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** Takes the page's main section, or what Readability finds when there is none. */
export function extractPage(html: string, url: string): ExtractedPage {
  const document = parseDocument(html);
  const main = [...document.querySelectorAll('main, [role="main"], #content, article')].find(
    (e) => toMarkdown(e, url).length >= MIN_MAIN_TEXT,
  );
  const heading = (main ?? document).querySelector('h1')?.textContent;
  const title = [heading, document.querySelector('title')?.textContent]
    .map((t) => normalizeWhitespace(t ?? ''))
    .find(Boolean);
  const language = canonicalLanguage(document.documentElement?.getAttribute('lang'));

  let text = main ? toMarkdown(main, url) : '';
  if (!main && document.body) {
    // Readability changes the document, so the plain body is read first as a last resort.
    const body = toMarkdown(document.body, url);
    const article = new Readability(document as never).parse();
    const readable = article?.content
      ? parseDocument(`<html><body>${article.content}</body></html>`).body
      : null;
    const content = readable ? toMarkdown(readable, url) : '';
    text = content.length >= MIN_MAIN_TEXT ? content : body;
  }
  return { title, text, language };
}

function canonicalLanguage(value: string | null | undefined): string | undefined {
  try {
    const [tag] = Intl.getCanonicalLocales(value?.trim() || []);
    return tag && /^[a-z]{2}(-[A-Z]{2})?$/.test(tag) ? tag : undefined;
  } catch {
    return undefined;
  }
}

function toMarkdown(root: HtmlNode, baseUrl: string): string {
  return render(root, baseUrl)
    .split('\n')
    .map((line) => line.replace(/[^\S\n]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function render(node: HtmlNode, baseUrl: string): string {
  if (node.nodeType === 3) return (node.textContent ?? '').replace(/\s+/g, ' ');
  if (node.nodeType !== 1) return '';
  const element = node as HtmlElement;
  const tag = element.tagName.toUpperCase();
  if (IGNORED.has(tag)) return '';
  const inside = () => [...element.childNodes].map((c) => render(c, baseUrl)).join('');
  const line = () => normalizeWhitespace(inside());

  if (/^H[1-6]$/.test(tag)) {
    // `textContent`: collapsible FAQ questions are often buttons inside a heading.
    const text = normalizeWhitespace(element.textContent ?? '');
    return text ? `\n\n${'#'.repeat(Number(tag[1]))} ${text}\n\n` : '';
  }
  if (tag === 'BR') return '\n';
  if (tag === 'A') return link(element, line(), baseUrl);
  if (tag === 'LI') return `\n- ${inside().trim()}`;
  if (tag === 'UL' || tag === 'OL') return `\n${inside()}\n\n`;
  if (tag === 'TR') {
    const cells = [...element.children].map((c) => normalizeWhitespace(render(c, baseUrl)));
    return cells.some(Boolean) ? `\n| ${cells.join(' | ')} |` : '';
  }
  if (tag === 'TABLE') return `\n\n${inside()}\n\n`;
  return BLOCKS.has(tag) ? `\n\n${inside()}\n\n` : inside();
}

/** Keeps web links, so an answer can point to a form or a price list. */
function link(element: HtmlElement, text: string, baseUrl: string): string {
  const href = element.getAttribute('href');
  if (!text || !href || href.startsWith('#')) return text;
  try {
    const url = new URL(href, baseUrl);
    return /^https?:$/.test(url.protocol) ? `[${text}](${url.href})` : text;
  } catch {
    return text;
  }
}
