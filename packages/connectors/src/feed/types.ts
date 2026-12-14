/** Bytes of a feed: a Node Readable, a web ReadableStream, or any (async) iterable of chunks. */
export type FeedSource = AsyncIterable<Uint8Array> | Iterable<Uint8Array>;

export type FeedIssueCode =
  'missing_field' | 'invalid_value' | 'invalid_item' | 'invalid_json' | 'invalid_record';

/** A problem with one item. The item is skipped; parsing continues. */
export interface FeedIssue {
  code: FeedIssueCode;
  message: string;
  /** The item's ID in the feed, when known. */
  itemId?: string;
  /** 1-based item position (XML) or line/record number (CSV, NDJSON). */
  position?: number;
}

export interface FeedParseOptions {
  /** Language of the shop's texts, e.g. "cs". Feeds do not carry it. */
  language: string;
  /** ISO timestamp written to every product's `updatedAt` (normally the fetch time). */
  updatedAt: string;
  /** Currency when the feed does not state one (Heureka, Zboží, CSV). Default "CZK". */
  currency?: string;
  /** Called for every skipped item. */
  onIssue?: (issue: FeedIssue) => void;
  /** Stops parsing early (throws the signal's reason). */
  signal?: AbortSignal;
}

/**
 * The feed as a whole cannot be read (malformed or truncated XML, unknown encoding, broken CSV).
 * Items yielded before the error are valid, but the feed is incomplete: a sync MUST NOT treat
 * products missing from it as deleted.
 */
export class FeedParseError extends Error {
  override readonly name = 'FeedParseError';
  readonly itemsBeforeError: number;
  constructor(message: string, itemsBeforeError: number, options?: { cause?: unknown }) {
    super(message, options);
    this.itemsBeforeError = itemsBeforeError;
  }
}
