import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type EvalCase, EvalCaseSchema } from '@eshop-chat/contracts';

/** Required variable from prototype-dify/.env (see .env.example); never printed. */
export function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Set ${name} in prototype-dify/.env (see .env.example)`);
  return v;
}

export const DATASET_FILE = fileURLToPath(new URL('../../evals/dataset.jsonl', import.meta.url));
export const RESULTS_DIR = fileURLToPath(new URL('../results/', import.meta.url));

export function loadDataset(path = DATASET_FILE): EvalCase[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => EvalCaseSchema.parse(JSON.parse(l)));
}
