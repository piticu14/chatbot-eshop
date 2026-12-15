import type { Connector } from './connector.ts';
import { crawlerConnector } from './crawler/index.ts';
import { feedConnector } from './feed/connector.ts';
import { pushConnector } from './push/index.ts';

/** Configs are validated with `manifest.configSchema` before use, so `unknown` is safe here. */
const CONNECTORS = [feedConnector, pushConnector, crawlerConnector] as unknown as Connector[];

const byId = new Map(CONNECTORS.map((c) => [c.manifest.id, c]));

export function getConnector(id: string): Connector | undefined {
  return byId.get(id);
}

export const connectorIds = [...byId.keys()];
