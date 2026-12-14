import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  analyse,
  expectedKeys,
  losses,
  type RecordedCase,
  suggestThreshold,
  tuningCases,
} from './chatflow/tuning.ts';
import { DATASETS, type DatasetKind, META } from './config.ts';
import { DifyKnowledgeClient } from './dify.ts';
import { env, loadDataset, RESULTS_DIR } from './env.ts';

/**
 * pnpm --filter prototype-dify tune-retrieval [--record]
 * --record: queries both knowledge bases for every tuning case (paid: Voyage embedding + rerank,
 * about 2 calls per case) and stores the scores in results/retrieval-scores.json.
 * Without --record: analyses the stored scores offline (free).
 */
const SCORES = `${RESULTS_DIR}retrieval-scores.json`;
const THRESHOLDS = Array.from({ length: 15 }, (_, i) => Math.round(i * 5) / 100); // 0 … 0.70

const { values: args } = parseArgs({ options: { record: { type: 'boolean', default: false } } });

async function record(): Promise<RecordedCase[]> {
  const api = new DifyKnowledgeClient(env('DIFY_API_URL'), env('DIFY_DATASET_API_KEY'));
  const ids = {} as Record<DatasetKind, string>;
  for (const kind of Object.keys(DATASETS) as DatasetKind[]) {
    const id = await api.findDataset(DATASETS[kind].name);
    if (!id) throw new Error(`knowledge base ${DATASETS[kind].name} not found`);
    ids[kind] = id;
  }
  const out: RecordedCase[] = [];
  for (const c of tuningCases(loadDataset())) {
    const chunks = [];
    for (const kind of Object.keys(ids) as DatasetKind[]) {
      for (const r of await api.retrieve(ids[kind], c.question)) {
        const ext = String(r.metadata[META.externalId] ?? r.documentName);
        chunks.push({ key: kind === 'pages' ? `page:${ext}` : ext, score: r.score });
      }
    }
    out.push({
      id: c.id,
      category: c.category,
      query: c.question,
      expected: expectedKeys(c),
      chunks,
    });
    process.stdout.write('.');
  }
  process.stdout.write('\n');
  writeFileSync(
    SCORES,
    `${JSON.stringify({ recordedAt: new Date().toISOString(), cases: out }, null, 1)}\n`,
  );
  console.log(`recorded ${out.length} cases → ${SCORES}`);
  return out;
}

async function main(): Promise<void> {
  const cases: RecordedCase[] = args.record
    ? await record()
    : JSON.parse(readFileSync(SCORES, 'utf8')).cases;
  const rows = analyse(cases, THRESHOLDS);
  const pct = (x: number) => `${(x * 100).toFixed(0)} %`.padStart(6);
  console.log(
    `${cases.filter((c) => c.expected.length).length} positive, ${cases.filter((c) => !c.expected.length).length} negative cases`,
  );
  console.log('threshold  hit rate  recall  context  noise');
  for (const r of rows)
    console.log(
      `${r.threshold.toFixed(2).padStart(9)}  ${pct(r.hitRate)}  ${pct(r.recall)}  ${r.context.toFixed(2).padStart(7)}  ${r.noise.toFixed(2).padStart(5)}`,
    );
  const t = suggestThreshold(rows);
  console.log(`suggested score_threshold: ${t}`);
  for (const l of losses(cases, 0))
    console.log(`not retrieved even without a threshold: ${l.id} ${l.missing.join(', ')}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
