import sax from 'sax';
import { decodeText } from './text.ts';
import { FeedParseError, type FeedSource } from './types.ts';

/**
 * One feed item read from XML. Element names are local names (namespace prefix dropped), so
 * `g:price` → `price` and Zboží's default namespace makes no difference.
 * - `fields`: text of direct children, repeated elements in order.
 * - `groups`: direct children that contain elements (Heureka PARAM, DELIVERY; Google
 *   product_detail, shipping), each as a map of its children's text.
 */
export interface XmlItem {
  fields: Map<string, string[]>;
  groups: Map<string, Record<string, string>[]>;
  /** 1-based position of the item in the feed. */
  position: number;
}

const localName = (name: string) => name.slice(name.indexOf(':') + 1);

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/**
 * Streams items out of an XML feed without building a DOM. `itemTags` are the local names of item
 * elements (e.g. SHOPITEM, item, entry). Strict XML: malformed or truncated input throws
 * FeedParseError after all items before the error have been yielded.
 */
export async function* readXmlItems(
  source: FeedSource,
  tags: { root: ReadonlySet<string>; item: ReadonlySet<string> },
  signal?: AbortSignal,
): AsyncGenerator<XmlItem> {
  const parser = sax.parser(true, { trim: false, normalize: false, position: true });
  const ready: XmlItem[] = [];
  let failure: Error | undefined;
  let failureAt = '';
  let count = 0;
  let rootSeen = false;

  // Element stack inside the current item: depth 0 = item, 1 = field/group, 2 = group member.
  let item: XmlItem | undefined;
  let depth = -1;
  let fieldName = '';
  let fieldText = '';
  let fieldHasChildren = false;
  let fieldHref: string | undefined;
  let group: Record<string, string> | undefined;
  let memberName = '';
  let memberText = '';

  const setFailure = (err: Error) => {
    if (failure) return;
    failure = err;
    failureAt = ` at line ${parser.line + 1}, column ${parser.column + 1}`;
  };
  parser.onerror = setFailure;
  parser.onopentag = (tag) => {
    if (failure) return;
    const name = localName(tag.name);
    if (!rootSeen) {
      rootSeen = true;
      // An HTML error page or a wrong URL must not look like an empty feed (a sync would delete
      // every product).
      if (!tags.root.has(name)) {
        setFailure(
          new Error(
            `unexpected root element <${tag.name}>, expected ${[...tags.root].join(' or ')}`,
          ),
        );
        return;
      }
    }
    if (item === undefined) {
      if (tags.item.has(name)) {
        item = { fields: new Map(), groups: new Map(), position: ++count };
        depth = 0;
      }
      return;
    }
    depth++;
    if (depth === 1) {
      fieldName = name;
      fieldText = '';
      fieldHasChildren = false;
      const href = (tag.attributes as Record<string, string>).href;
      fieldHref = typeof href === 'string' ? href : undefined;
      group = undefined;
    } else if (depth === 2) {
      fieldHasChildren = true;
      group ??= {};
      memberName = name;
      memberText = '';
    }
  };
  const onText = (text: string) => {
    if (failure || item === undefined) return;
    if (depth === 1) fieldText += text;
    else if (depth === 2) memberText += text;
  };
  parser.ontext = onText;
  parser.oncdata = onText;
  parser.onclosetag = () => {
    if (failure || item === undefined) return;
    if (depth === 2 && group) {
      group[memberName] = (group[memberName] ? `${group[memberName]}, ` : '') + memberText.trim();
    } else if (depth === 1) {
      if (fieldHasChildren && group) push(item.groups, fieldName, group);
      else {
        const text = fieldText.trim();
        push(item.fields, fieldName, text.length > 0 ? text : (fieldHref ?? ''));
      }
    } else if (depth === 0) {
      ready.push(item);
      item = undefined;
    }
    depth--;
  };

  const fail = (cause: unknown): FeedParseError => {
    const msg = cause instanceof Error ? cause.message.split('\n')[0] : String(cause);
    return new FeedParseError(`Malformed XML feed${failureAt}: ${msg}`, count - (item ? 1 : 0), {
      cause,
    });
  };

  try {
    for await (const text of decodeText(source, { xml: true, ...(signal ? { signal } : {}) })) {
      if (!failure) parser.write(text);
      yield* ready.splice(0);
      if (failure) throw fail(failure);
    }
    parser.close();
    if (!rootSeen) setFailure(new Error('the feed is empty (no XML root element)'));
  } catch (err) {
    if (err instanceof FeedParseError) throw err;
    if (err instanceof RangeError) {
      throw new FeedParseError(`Unsupported feed encoding: ${err.message}`, count, { cause: err });
    }
    if (signal?.aborted) throw err;
    failure ??= err instanceof Error ? err : new Error(String(err));
  }
  yield* ready.splice(0);
  if (failure) throw fail(failure);
}

/** First non-empty value of a field. */
export function first(item: XmlItem, ...names: string[]): string | undefined {
  for (const n of names) {
    const v = item.fields.get(n)?.find((s) => s.length > 0);
    if (v !== undefined) return v;
  }
  return undefined;
}
