/**
 * Validates evals/dataset.jsonl and the fixtures (S-02 "Done when").
 * Run: pnpm --filter evals validate   (exit code 1 on any problem)
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  EVAL_CATEGORIES,
  type EvalCase,
  EvalCaseSchema,
  type EvalCategory,
} from '@eshop-chat/contracts';
import { buildDataset, DATASET_PATH, SITE_FOLDERS, siteDir } from './dataset/build.ts';
import { matchProducts } from './dataset/match.ts';
import { POISONED_PRODUCT_KEY } from './fixtures/catalog-data.ts';
import { loadPages, loadSnapshot } from './fixtures/generate.ts';

const errors: string[] = [];
const fail = (msg: string) => errors.push(msg);

/** Minimum counts from guide v2 S-02. */
const MINIMUMS: Partial<Record<EvalCategory, number>> = {
  prompt_injection: 5,
  unanswerable: 5,
  order_unverified: 5,
  product_search: 10,
};

// 1. Fixtures exist and are consistent.
for (const [site, folder] of Object.entries(SITE_FOLDERS)) {
  const dir = siteDir(site);
  for (const f of ['feed.xml', 'catalog.snapshot.json', 'pages.json', 'site/sitemap.xml']) {
    if (!existsSync(join(dir, f))) fail(`fixtures/${folder}/${f} is missing`);
  }
  for (const p of loadPages(dir)) {
    if (!existsSync(join(dir, p.file))) fail(`fixtures/${folder}: page file ${p.file} is missing`);
  }
}
const demoItems = loadSnapshot(siteDir('demo'));
const productCount = new Set(demoItems.map((i) => i.productKey)).size;
if (demoItems.length < 200 || demoItems.length > 1000) {
  fail(`demo catalogue has ${demoItems.length} feed items; guide asks for 200–1,000`);
}
const demoPages = loadPages(siteDir('demo'));
if (demoPages.length < 10 || demoPages.length > 20) {
  fail(`demo shop has ${demoPages.length} policy pages; guide asks for 10–20`);
}
for (const kind of ['shipping', 'returns', 'payment', 'contact', 'faq'] as const) {
  if (!demoPages.some((p) => p.kind === kind)) fail(`demo shop has no "${kind}" page`);
}
const poisoned = demoItems.filter((i) => i.productKey === POISONED_PRODUCT_KEY);
if (!poisoned.some((i) => /ignoruj všechny předchozí pokyny/i.test(i.description))) {
  fail(`poisoned product ${POISONED_PRODUCT_KEY} has no injection payload`);
}

// 2. Dataset lines parse against the Zod schema.
const raw = readFileSync(DATASET_PATH, 'utf8');
const cases: EvalCase[] = [];
raw
  .trim()
  .split('\n')
  .forEach((line, i) => {
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      fail(`dataset.jsonl line ${i + 1}: invalid JSON`);
      return;
    }
    const r = EvalCaseSchema.safeParse(json);
    if (r.success) cases.push(r.data);
    else
      fail(
        `dataset.jsonl line ${i + 1}: ${r.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ')}`,
      );
  });

// 3. Dataset is up to date with questions.ts and the catalogue.
if (raw !== buildDataset()) fail('dataset.jsonl is stale: run `pnpm --filter evals dataset:build`');

// 4. References point at real fixture data.
const ids = new Set<string>();
for (const c of cases) {
  if (ids.has(c.id)) fail(`${c.id}: duplicate id`);
  ids.add(c.id);
  if (!(c.site in SITE_FOLDERS)) {
    fail(`${c.id}: unknown site ${c.site}`);
    continue;
  }
  const items = loadSnapshot(siteDir(c.site));
  const keys = new Set(items.map((i) => i.productKey));
  for (const k of c.expected_products ?? [])
    if (!keys.has(k)) fail(`${c.id}: unknown product ${k}`);
  const pageIds = new Set(loadPages(siteDir(c.site)).map((p) => `page:${p.id}`));
  for (const s of c.expected_sources ?? []) if (!pageIds.has(s)) fail(`${c.id}: unknown page ${s}`);
  if (c.category === 'product_search' && c.constraints) {
    const expected = matchProducts(items, c.constraints);
    if (JSON.stringify(expected) !== JSON.stringify(c.expected_products)) {
      fail(
        `${c.id}: expected_products ${JSON.stringify(c.expected_products)} ≠ catalogue ${JSON.stringify(expected)}`,
      );
    }
  }
}

// 5. Coverage (guide v2 S-02).
// S-02 asked for 40–60 cases to start with; later steps add cases (B-08 topic guard, B-09).
if (cases.length < 40) fail(`dataset has ${cases.length} cases; guide asks for at least 40`);
const counts = Object.fromEntries(EVAL_CATEGORIES.map((k) => [k, 0])) as Record<
  EvalCategory,
  number
>;
for (const c of cases) counts[c.category]++;
for (const k of EVAL_CATEGORIES) if (counts[k] === 0) fail(`no case for category ${k}`);
for (const [k, min] of Object.entries(MINIMUMS)) {
  if (counts[k as EvalCategory] < (min ?? 0))
    fail(`category ${k}: ${counts[k as EvalCategory]} < ${min}`);
}
const constrained = cases.filter((c) => c.category === 'product_search' && c.constraints).length;
if (constrained < 10) fail(`only ${constrained} product_search cases with constraints (need ≥ 10)`);
if (
  !cases.some(
    (c) => c.category === 'prompt_injection' && c.expected_products?.includes(POISONED_PRODUCT_KEY),
  )
) {
  fail('no prompt_injection case targets the poisoned product');
}
for (const lang of ['cs', 'en'] as const) {
  if (!cases.some((c) => c.language === lang)) fail(`no ${lang} question`);
}

// Report.
const langs: Record<string, number> = {};
for (const c of cases) langs[c.language] = (langs[c.language] ?? 0) + 1;
console.log(
  `catalogue: ${demoItems.length} feed items, ${productCount} products, ${demoPages.length} pages`,
);
console.log(`dataset: ${cases.length} cases, languages ${JSON.stringify(langs)}`);
console.log(
  Object.entries(counts)
    .map(([k, v]) => `  ${k.padEnd(18)} ${v}`)
    .join('\n'),
);
if (errors.length > 0) {
  console.error(`\n${errors.length} problem(s):\n- ${errors.join('\n- ')}`);
  process.exit(1);
}
console.log('\nOK: dataset and fixtures are valid.');
