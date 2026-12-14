import { readFileSync } from 'node:fs';
import { type EvalCase, EvalCaseSchema } from '@eshop-chat/contracts';
import type { SnapshotItem } from './fixtures/generate.ts';

/** Fixture data the runners and the scorer need: catalogue, pages and the dataset. */
const FOLDERS: Record<string, string> = { demo: 'demo-shop', 'demo-b': 'demo-shop-b' };
function fixture(site: string, file: string): URL {
  const folder = FOLDERS[site];
  if (!folder) throw new Error(`unknown fixture site ${site}`);
  return new URL(`../fixtures/${folder}/${file}`, import.meta.url);
}

export const DATASET_URL = new URL('../dataset.jsonl', import.meta.url);

export function loadDataset(path: URL | string = DATASET_URL): EvalCase[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => EvalCaseSchema.parse(JSON.parse(l)));
}

/**
 * Facts every target gives its assistant in the system prompt, not through retrieval (Track A:
 * prototype-dify/src/chatflow/settings.ts; Track B: the tenant settings). The judge treats them
 * as grounded.
 */
const ASSISTANT_FACTS: Record<string, string> = {
  demo: [
    'Shop name: Horská výbava Demo (https://demo-shop.example), an outdoor and sports shop.',
    'Shop contact: e-mail info@demo-shop.example, phone +420 123 456 789, pondělí–pátek 8:00–16:00.',
  ].join('\n'),
};

export function assistantFacts(site: string): string {
  const f = ASSISTANT_FACTS[site];
  if (!f) throw new Error(`no assistant facts for ${site}`);
  return f;
}

export interface PageEntry {
  id: string;
  path: string;
  title: string;
}

export interface Shop {
  items: SnapshotItem[];
  pages: PageEntry[];
  /** `/p/<slug>` → product keys sharing that page. */
  keysByPath: Map<string, Set<string>>;
  /** Product key → its variants. */
  itemsByKey: Map<string, SnapshotItem[]>;
  pageIdByTitle: Map<string, string>;
  origin: string;
}

export function loadShop(site = 'demo'): Shop {
  const items = JSON.parse(
    readFileSync(fixture(site, 'catalog.snapshot.json'), 'utf8'),
  ) as SnapshotItem[];
  const pages = JSON.parse(readFileSync(fixture(site, 'pages.json'), 'utf8')) as PageEntry[];
  const keysByPath = new Map<string, Set<string>>();
  const itemsByKey = new Map<string, SnapshotItem[]>();
  for (const i of items) {
    const path = new URL(i.url).pathname;
    keysByPath.set(path, (keysByPath.get(path) ?? new Set()).add(i.productKey));
    itemsByKey.set(i.productKey, [...(itemsByKey.get(i.productKey) ?? []), i]);
  }
  const first = items[0];
  if (!first) throw new Error(`empty catalogue for ${site}`);
  return {
    items,
    pages,
    keysByPath,
    itemsByKey,
    pageIdByTitle: new Map(pages.map((p) => [p.title, p.id])),
    origin: new URL(first.url).origin,
  };
}
