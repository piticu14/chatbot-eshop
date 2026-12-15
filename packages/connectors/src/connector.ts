import type { CanonicalPage, CanonicalProduct } from '@eshop-chat/contracts';
import type { z } from 'zod';
import type { SafeFetch } from './safe-fetch.ts';

/**
 * The adapter contract (stack doc §5.6.3). The core knows only this interface; a new platform is one
 * folder plus one line in `registry.ts`. Methods for orders, carts and webhooks join with the steps
 * that use them (B-10, B-15).
 */
export type Capability = 'catalog' | 'content' | 'orders' | 'cart' | 'customer' | 'webhooks';

export interface ConnectorManifest<Config> {
  /** Stored in `data_sources.connector_id`. Never change it. */
  id: string;
  name: string;
  capabilities: readonly Capability[];
  /** What the merchant fills in. Stored encrypted. */
  configSchema: z.ZodType<Config>;
  auth: 'none' | 'api_key' | 'oauth' | 'hmac';
}

/** The source as a whole cannot be used. The message is shown to the merchant. */
export class SourceError extends Error {
  override readonly name = 'SourceError';
}

/** An item that could not be read. */
export interface SyncIssue {
  code: string;
  message: string;
  /** The item's ID, when known. It still exists in the shop, so the sync must not delete it. */
  itemId?: string;
}

export interface SyncContext<Config> {
  config: Config;
  /** The site's language, for sources that do not state one. */
  language: string;
  now: Date;
  /** The only way to reach the network. */
  fetch: SafeFetch;
  /** Waits for this host's next free slot, shared by all syncs. */
  waitForHost: (host: string, intervalMs: number) => Promise<void>;
  /** What the last complete sync returned as `nextState`. */
  state?: Record<string, string>;
  onIssue: (issue: SyncIssue) => void;
  signal: AbortSignal;
}

/**
 * `items` is the complete list: whatever is missing gets deleted. So an adapter must throw when it
 * could not read everything, and report single unreadable items through `onIssue`.
 */
export type SyncResult<T> =
  | { unchanged: true }
  | { unchanged: false; items: AsyncIterable<T>; nextState?: Record<string, string> };

export interface Connector<Config = unknown> {
  manifest: ConnectorManifest<Config>;
  syncCatalog?(context: SyncContext<Config>): Promise<SyncResult<CanonicalProduct>>;
  syncContent?(context: SyncContext<Config>): Promise<SyncResult<CanonicalPage>>;
}
