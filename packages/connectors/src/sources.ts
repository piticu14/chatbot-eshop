import { getConnector } from './registry.ts';

const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
const MIN_INTERVAL_MS = 15 * UNITS.m;

/** "30m", "6h" or "1d" in milliseconds. At least 15 minutes, to be polite to the shop's server. */
export function parseSchedule(schedule: string): number {
  const [, amount, unit] = /^([1-9]\d{0,3})([mhd])$/.exec(schedule) ?? [];
  const ms = Number(amount) * UNITS[unit as keyof typeof UNITS];
  if (!(ms >= MIN_INTERVAL_MS))
    throw new SourceInputError('The schedule must look like 30m, 6h or 1d (min. 15m)');
  return ms;
}

/** A data source the merchant or operator asked for cannot be added; the message is safe to show. */
export class SourceInputError extends Error {}

/**
 * Checks a new data source (worker CLI and merchant API, B-12): the connector must sync, its settings
 * must match its schema, and the schedule must be valid. Returns the parsed settings, which the
 * caller stores encrypted.
 */
export function checkSourceInput(source: {
  connectorId: string;
  config: unknown;
  schedule?: string | undefined;
}): { connectorId: string; config: unknown; schedule: string | null } {
  const connector = getConnector(source.connectorId);
  if (!connector?.syncCatalog && !connector?.syncContent) {
    throw new SourceInputError(`"${source.connectorId}" is not a source that can be synced`);
  }
  const parsed = connector.manifest.configSchema.safeParse(source.config);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (i) => `${i.path.join('.') || 'config'}: ${i.message}`,
    );
    throw new SourceInputError(`Invalid settings: ${problems.join('; ')}`);
  }
  if (source.schedule) parseSchedule(source.schedule);
  return {
    connectorId: source.connectorId,
    config: parsed.data,
    schedule: source.schedule ?? null,
  };
}
