/** Connectors (stack doc §5.6.3): the adapter contract, the registry and the generic adapters. */
export {
  type Capability,
  type Connector,
  type ConnectorManifest,
  SourceError,
  type SyncContext,
  type SyncIssue,
  type SyncResult,
} from './connector.ts';
export * from './feed/index.ts';
export { connectorIds, getConnector } from './registry.ts';
export { createSafeFetch, FetchError, type SafeFetch } from './safe-fetch.ts';
