import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildChatflow } from './chatflow/build.ts';
import { type AnswerModel, MODELS } from './chatflow/settings.ts';
import { DATASETS } from './config.ts';
import { DifyKnowledgeClient } from './dify.ts';
import { env } from './env.ts';

/**
 * pnpm --filter prototype-dify chatflow
 * Writes dist/chatflow/demo-shop-<model>.yml for Dify's "Import DSL" (A-04). The knowledge-base
 * IDs belong to this Dify install, so they are looked up by name instead of being committed.
 * The file is JSON, which is valid YAML: no YAML dependency is needed.
 */
async function main(): Promise<void> {
  const api = new DifyKnowledgeClient(env('DIFY_API_URL'), env('DIFY_DATASET_API_KEY'));
  const products = await api.findDataset(DATASETS.products.name);
  const pages = await api.findDataset(DATASETS.pages.name);
  if (!products || !pages) throw new Error('knowledge bases not found: run the A-03 ingest first');

  const out = fileURLToPath(new URL('../dist/chatflow/', import.meta.url));
  mkdirSync(out, { recursive: true });
  for (const model of Object.keys(MODELS) as AnswerModel[]) {
    const file = `${out}demo-shop-${model}.yml`;
    writeFileSync(
      file,
      `${JSON.stringify(buildChatflow({ model, datasetIds: { products, pages } }), null, 2)}\n`,
    );
    console.log(`wrote ${file}`);
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
