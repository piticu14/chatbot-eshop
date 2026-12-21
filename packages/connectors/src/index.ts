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
export {
  createOrderLookup,
  ORDER_LOOKUP_MAX_BYTES,
  ORDER_LOOKUP_TIMEOUT_MS,
  type OrderLookup,
  type OrderLookupCall,
  OrderLookupError,
  type OrderProof,
} from './orders/lookup.ts';
export {
  type CustomerCheck,
  newSiteSecret,
  signCustomer,
  signWebhook,
  verifyCustomer,
  verifyWebhook,
} from './orders/signing.ts';
export { connectorIds, getConnector } from './registry.ts';
export { createSafeFetch, FetchError, type SafeFetch } from './safe-fetch.ts';
export { checkSourceInput, parseSchedule, SourceInputError } from './sources.ts';
