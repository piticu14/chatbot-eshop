import { safeUrl } from './safe-url.ts';

/**
 * The small part of Markdown that answers use, parsed to plain data. The view turns it into elements,
 * so no HTML string ever exists. HTML and images in an answer stay visible as text.
 */
export type Inline =
  | string
  | { type: 'strong' | 'em' | 'code'; text: string }
  | { type: 'link'; text: string; href: string };

export type Block =
  | { type: 'paragraph' | 'heading'; content: Inline[] }
  | { type: 'code'; text: string }
  | { type: 'list'; ordered: boolean; start: number; items: Inline[][] };

const INLINE =
  /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\s][^*\n]*)\*|(?<!!)\[([^\]\n]+)\]\(([^()\s]+)\)|https?:\/\/[^\s<>"'`*)\]]+/g;

export function parseInline(text: string): Inline[] {
  const result: Inline[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const [whole, code, strong, em, label, target] = match;
    let end = match.index + whole.length;
    let node: Inline | undefined;
    if (code) node = { type: 'code', text: code };
    else if (strong) node = { type: 'strong', text: strong };
    else if (em) node = { type: 'em', text: em };
    else if (label) {
      const href = safeUrl(target);
      if (href) node = { type: 'link', text: label, href };
    } else {
      const bare = whole.replace(/[.,;:!?]+$/, '');
      const href = safeUrl(bare);
      end = match.index + bare.length;
      if (href) node = { type: 'link', text: bare, href };
    }
    if (!node) continue;
    if (match.index > last) result.push(text.slice(last, match.index));
    result.push(node);
    last = end;
  }
  if (last < text.length) result.push(text.slice(last));
  return result;
}

export function parseMarkdown(text: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let code: string[] | undefined;
  const flush = () => {
    if (paragraph.length) {
      blocks.push({ type: 'paragraph', content: parseInline(paragraph.join('\n')) });
    }
    paragraph = [];
  };

  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('```')) {
      if (code) blocks.push({ type: 'code', text: code.join('\n') });
      else flush();
      code = code ? undefined : [];
      continue;
    }
    if (code) {
      code.push(line);
      continue;
    }
    const heading = line.match(/^#{1,6} (.+)/);
    const item = line.match(/^\s*(?:[-*•]|(\d{1,3})[.)]) (.+)/);
    if (heading?.[1]) {
      flush();
      blocks.push({ type: 'heading', content: parseInline(heading[1]) });
    } else if (item?.[2]) {
      flush();
      const ordered = item[1] !== undefined;
      const previous = blocks.at(-1);
      const content = parseInline(item[2]);
      if (previous?.type === 'list' && previous.ordered === ordered) previous.items.push(content);
      else blocks.push({ type: 'list', ordered, start: Number(item[1] ?? 1), items: [content] });
    } else if (line.trim() === '') flush();
    else paragraph.push(line);
  }
  // Still streaming: show an unfinished code block too.
  if (code) blocks.push({ type: 'code', text: code.join('\n') });
  flush();
  return blocks;
}
