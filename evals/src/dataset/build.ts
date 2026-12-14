/**
 * Builds evals/dataset.jsonl from questions.ts (S-02).
 * For product_search, expected_products is computed from the constraints and the fixture catalogue.
 * Run: pnpm --filter evals dataset:build
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type EvalCase, EvalCaseSchema } from '@eshop-chat/contracts';
import { FIXTURES_DIR, loadSnapshot, type SnapshotItem } from '../fixtures/generate.ts';
import { matchProducts } from './match.ts';
import { QUESTIONS } from './questions.ts';

/** Dataset `site` → fixture folder. */
export const SITE_FOLDERS: Record<string, string> = { demo: 'demo-shop', 'demo-b': 'demo-shop-b' };

export const DATASET_PATH = join(FIXTURES_DIR, '..', 'dataset.jsonl');

export function siteDir(site: string): string {
  const folder = SITE_FOLDERS[site];
  if (folder === undefined) throw new Error(`Unknown site "${site}"`);
  return join(FIXTURES_DIR, folder);
}

export function buildDataset(): string {
  const catalogs = new Map<string, SnapshotItem[]>();
  const catalog = (site: string) => {
    let items = catalogs.get(site);
    if (items === undefined) {
      items = loadSnapshot(siteDir(site));
      catalogs.set(site, items);
    }
    return items;
  };
  const lines = QUESTIONS.map((q): string => {
    const c: EvalCase =
      q.category === 'product_search' && q.constraints !== undefined
        ? { ...q, expected_products: matchProducts(catalog(q.site), q.constraints) }
        : q;
    return JSON.stringify(EvalCaseSchema.parse(c));
  });
  return `${lines.join('\n')}\n`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = buildDataset();
  writeFileSync(DATASET_PATH, out);
  console.log(`wrote ${out.trim().split('\n').length} cases to evals/dataset.jsonl`);
}
