import { ulid } from 'ulid';

/** Prefixed ULIDs (guide §5.3): sortable by time, and the prefix shows what an ID refers to. */
export const ID_PREFIXES = {
  tenant: 'ten',
  site: 'site',
  dataSource: 'src',
  product: 'prod',
  page: 'page',
  conversation: 'conv',
  message: 'msg',
  toolCall: 'tool',
} as const;

export type IdKind = keyof typeof ID_PREFIXES;

export function newId(kind: IdKind): string {
  return `${ID_PREFIXES[kind]}_${ulid()}`;
}

const TENANT_ID = /^ten_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

export function assertTenantId(value: string): void {
  if (!TENANT_ID.test(value)) throw new Error('Invalid tenant ID');
}
