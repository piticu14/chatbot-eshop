import { decodeHTML } from 'entities';
import type { FeedSource } from './types.ts';

const SNIFF_BYTES = 1024;

function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/** Encoding from a BOM or an XML declaration (`<?xml … encoding="windows-1250"?>`). */
export function sniffEncoding(head: Uint8Array, xml: boolean): string | undefined {
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) return 'utf-8';
  if (head[0] === 0xff && head[1] === 0xfe) return 'utf-16le';
  if (head[0] === 0xfe && head[1] === 0xff) return 'utf-16be';
  if (!xml) return undefined;
  const ascii = new TextDecoder('latin1').decode(head.subarray(0, SNIFF_BYTES));
  return /^\s*<\?xml[^>]*\bencoding\s*=\s*["']([A-Za-z0-9._-]+)["']/
    .exec(ascii)?.[1]
    ?.toLowerCase();
}

/**
 * Decodes a byte stream to text chunks. XML: encoding from BOM or declaration (default UTF-8).
 * Throws RangeError for an encoding the runtime does not support.
 */
export async function* decodeText(
  source: FeedSource,
  opts: { xml: boolean; encoding?: string; signal?: AbortSignal },
): AsyncGenerator<string> {
  const head: Uint8Array[] = [];
  let headLength = 0;
  let decoder: TextDecoder | undefined;
  for await (const chunk of source) {
    opts.signal?.throwIfAborted();
    if (decoder === undefined) {
      head.push(chunk);
      headLength += chunk.length;
      if (headLength < SNIFF_BYTES) continue;
      const bytes = concat(head);
      decoder = new TextDecoder(opts.encoding ?? sniffEncoding(bytes, opts.xml) ?? 'utf-8');
      yield decoder.decode(bytes, { stream: true });
      continue;
    }
    const text = decoder.decode(chunk, { stream: true });
    if (text.length > 0) yield text;
  }
  if (decoder === undefined) {
    const bytes = concat(head);
    decoder = new TextDecoder(opts.encoding ?? sniffEncoding(bytes, opts.xml) ?? 'utf-8');
    yield decoder.decode(bytes);
    return;
  }
  const rest = decoder.decode();
  if (rest.length > 0) yield rest;
}

/** Splits decoded text into lines (LF or CRLF), with 1-based line numbers. */
export async function* lines(text: AsyncIterable<string>): AsyncGenerator<[string, number]> {
  let buffer = '';
  let n = 0;
  for await (const chunk of text) {
    buffer += chunk;
    let i = buffer.indexOf('\n');
    while (i !== -1) {
      yield [buffer.slice(0, i).replace(/\r$/, ''), ++n];
      buffer = buffer.slice(i + 1);
      i = buffer.indexOf('\n');
    }
  }
  if (buffer.length > 0) yield [buffer.replace(/\r$/, ''), ++n];
}

/** Collapses all whitespace (incl. NBSP) to single spaces and trims. */
export function normalizeWhitespace(s: string): string {
  return s.replace(/[\s ]+/g, ' ').trim();
}

const BLOCK_TAGS = /<\/?(?:p|div|br|li|ul|ol|h[1-6]|tr|td|th|table|section|article)\b[^>]*>/gi;

/**
 * Product descriptions arrive as HTML (often inside CDATA) or HTML-escaped text. Produces plain text:
 * drops script/style/comments, turns block tags into spaces, removes the rest, decodes entities.
 * The result is text for the model and the index, never HTML for rendering.
 */
export function htmlToText(html: string): string {
  const withoutCode = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const text = withoutCode.replace(BLOCK_TAGS, ' ').replace(/<[^>]*>/g, '');
  return normalizeWhitespace(decodeHTML(text));
}

/** Text field: trimmed, whitespace collapsed, empty → undefined. */
export function cleanText(s: string | undefined): string | undefined {
  if (s === undefined) return undefined;
  const t = normalizeWhitespace(s);
  return t.length > 0 ? t : undefined;
}
