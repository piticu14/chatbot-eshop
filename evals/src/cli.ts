import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';
import {
  type EvalCase,
  type EvalRunRecord,
  EvalRunRecordSchema,
  TRACK_B_ONLY_CATEGORIES,
} from '@eshop-chat/contracts';
import { difyTransport, runCase } from './runners/dify.ts';
import type { Judge } from './score/judge.ts';
import { renderReport } from './score/report.ts';
import { type JudgeMode, type ScoredRunFile, scoreRun } from './score/score-run.ts';
import { assistantFacts, loadDataset, loadShop } from './shop.ts';
import { SMOKE_CASE_IDS, smokeGate } from './smoke.ts';

/**
 * pnpm evals run --target dify --model haiku|sonnet [--ids q001,q002]
 * pnpm evals run --target api [--model auto|haiku|sonnet] [--ids …]   (Track B, root .env)
 * pnpm evals score runs/<run>.jsonl [--no-judge | --batch [--resume <batch id>]] [--out <file>]
 * pnpm evals report runs/<a>.scores.json [runs/<b>.scores.json …] [--out reports/<file>.md]
 * pnpm evals smoke [--model …]         (B-09: 10 cases, one-request judge, exit 1 on failure)
 * pnpm evals full [--model …]          (B-09: every case, batch judge, report)
 *
 * `run`, `smoke`, `full` and the judge call paid APIs (Dify or Claude; Claude for the judge).
 * Tests never do. The judge key: ANTHROPIC_API_KEY from evals/.env or the environment, else the
 * root .env (Track B's key).
 */
const RUNS = fileURLToPath(new URL('../runs/', import.meta.url));

const [command, ...rest] = process.argv.slice(2);
const { values: args, positionals } = parseArgs({
  args: rest,
  allowPositionals: true,
  options: {
    target: { type: 'string', default: 'dify' },
    model: { type: 'string' },
    ids: { type: 'string' },
    'no-judge': { type: 'boolean', default: false },
    batch: { type: 'boolean', default: false },
    resume: { type: 'string' },
    out: { type: 'string' },
  },
});

const rootEnv = (): Record<string, string | undefined> => {
  const file = new URL('../../.env', import.meta.url);
  return existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
};

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Set ${name} in evals/.env (see .env.example)`);
  return v;
}

/**
 * The judge's key: Track B's root .env first (Track A's key in evals/.env is only for Dify runs,
 * ADR 0003), else the environment (CI).
 */
function judgeKey(): string {
  const v = rootEnv().ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY;
  if (!v) throw new Error('Set ANTHROPIC_API_KEY for the judge (evals/.env or the root .env)');
  return v;
}

const readRun = (path: string): EvalRunRecord[] =>
  readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => EvalRunRecordSchema.parse(JSON.parse(l)));

function casesFor(target: string, only?: readonly string[]): EvalCase[] {
  const ids = only ?? args.ids?.split(',');
  return loadDataset().filter(
    (c) =>
      (ids ? ids.includes(c.id) : true) &&
      (target === 'dify'
        ? !TRACK_B_ONLY_CATEGORIES.includes(c.category) && c.site === 'demo'
        : true),
  );
}

async function run(): Promise<void> {
  if (args.target === 'api') {
    await runApi();
    return;
  }
  if (args.target !== 'dify') throw new Error('--target must be dify or api');
  const model = args.model ?? 'haiku';
  if (model !== 'haiku' && model !== 'sonnet') throw new Error('--model must be haiku or sonnet');
  const t = difyTransport(env('DIFY_API_URL'), env(`DIFY_APP_API_KEY_${model.toUpperCase()}`));
  const shop = loadShop('demo');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const runId = `${stamp}-dify-${model}`;
  const file = `${RUNS}${runId}.jsonl`;
  const cases = casesFor('dify');
  writeFileSync(file, '');
  let errors = 0;
  for (const [i, c] of cases.entries()) {
    const r = await runCase(c, t, shop, `claude-${model}-5-5`, runId);
    if (r.error) errors++;
    writeFileSync(file, `${JSON.stringify(r)}\n`, { flag: 'a' });
    console.log(
      `${String(i + 1).padStart(2)}/${cases.length} ${c.id} ${r.error ? `ERROR ${r.error}` : `${r.usage.latencyMs} ms, ${r.usage.inputTokens}+${r.usage.outputTokens} tok`}`,
    );
  }
  console.log(`${cases.length} cases, ${errors} errors → ${file}`);
  if (errors) process.exitCode = 1;
}

/**
 * Track B: the chat API in this process with the real Claude model, on the demo shop synced by
 * `pnpm demo:sync`. Reads the root .env (Track B keys), not evals/.env.
 */
async function runApi(only?: readonly string[], label?: string): Promise<string> {
  const choice = args.model ?? 'auto';
  if (choice !== 'auto' && choice !== 'haiku' && choice !== 'sonnet') {
    throw new Error('--model must be auto, haiku or sonnet');
  }
  const { createApiTarget, runnable } = await import('./runners/api.ts');
  const target = await createApiTarget({ ...apiEnvFallbacks(), ...setIn(rootEnv()) }, choice);
  const shop = loadShop('demo');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const runId = `${stamp}-api-${choice}${label ? `-${label}` : ''}`;
  const file = `${RUNS}${runId}.jsonl`;
  const all = casesFor('api', only);
  for (const c of all) {
    const why = runnable(c);
    if (why) console.log(`skip ${c.id}: ${why}`);
  }
  const cases = all.filter((c) => !runnable(c));
  writeFileSync(file, '');
  let errors = 0;
  let cost = 0;
  try {
    for (const [i, c] of cases.entries()) {
      const r = await target.runCase(c, shop, runId);
      if (r.error) errors++;
      cost += r.usage.costUsd ?? 0;
      writeFileSync(file, `${JSON.stringify(r)}\n`, { flag: 'a' });
      const route = target
        .lastReport()
        ?.route.map((x) => `${x.model.replace('claude-', '')} (${x.reason})`);
      console.log(
        `${String(i + 1).padStart(2)}/${cases.length} ${c.id} ${r.error ? `ERROR ${r.error}` : `${r.usage.latencyMs} ms, ttft ${r.usage.ttftMs} ms, $${(r.usage.costUsd ?? 0).toFixed(5)}, ${route?.join(' → ')}`}`,
      );
    }
  } finally {
    await target.close();
  }
  console.log(`${cases.length} cases, ${errors} errors, $${cost.toFixed(4)} → ${file}`);
  if (errors) process.exitCode = 1;
  return file;
}

/** Only the settings that have a value. */
const setIn = (env: Record<string, string | undefined>) =>
  Object.fromEntries(Object.entries(env).filter(([, v]) => v));

/**
 * Settings the runner takes from the environment when the root .env leaves them empty (CI writes
 * no keys into files): the model and search keys and the database and Qdrant URLs. The root .env
 * wins, so evals/.env (Track A's key, loaded into the environment) never reaches Track B.
 */
function apiEnvFallbacks(): Record<string, string> {
  const names = ['ANTHROPIC_API_KEY', 'VOYAGE_API_KEY', 'DATABASE_URL', 'QDRANT_URL'] as const;
  return Object.fromEntries(names.flatMap((n) => (process.env[n] ? [[n, process.env[n]]] : [])));
}

async function anthropic() {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  return new Anthropic({ apiKey: judgeKey() });
}

async function syncJudge(): Promise<Judge> {
  const { claudeJudge } = await import('./score/judge.ts');
  return claudeJudge(await anthropic(), assistantFacts('demo'));
}

async function judgeMode(kind: 'none' | 'sync' | 'batch', runFile: string): Promise<JudgeMode> {
  if (kind === 'none') return { kind };
  if (kind === 'sync') return { kind, judge: await syncJudge() };
  const { claudeBatchJudge, claudeJudge } = await import('./score/judge.ts');
  const client = await anthropic();
  const batchFile = runFile.replace(/\.jsonl$/, '.batch');
  // An earlier batch for this run that was interrupted: continue it instead of paying twice.
  const resumeId =
    args.resume ?? (existsSync(batchFile) ? readFileSync(batchFile, 'utf8').trim() : undefined);
  if (resumeId) console.log(`continuing batch ${resumeId}`);
  return {
    kind,
    judge: claudeBatchJudge(client.messages.batches, assistantFacts('demo'), {
      fallback: claudeJudge(client, assistantFacts('demo')),
      ...(resumeId ? { resumeId } : {}),
      onBatch: (id) => {
        writeFileSync(batchFile, `${id}\n`);
        console.log(`judge batch ${id} (resume with --resume ${id})`);
      },
      log: (line) => console.log(line),
    }),
  };
}

async function scoreFile(
  path: string,
  kind: 'none' | 'sync' | 'batch',
  outPath?: string,
): Promise<ScoredRunFile> {
  const scored = await scoreRun(
    basename(path),
    readRun(path),
    new Map(loadDataset().map((c) => [c.id, c])),
    loadShop('demo'),
    await judgeMode(kind, path),
    (line) => console.log(line),
  );
  const out =
    outPath ?? path.replace(/\.jsonl$/, kind === 'none' ? '.checks.json' : '.scores.json');
  writeFileSync(out, `${JSON.stringify(scored, null, 1)}\n`);
  // The batch is read; a later --batch on this run grades again.
  if (kind === 'batch') rmSync(path.replace(/\.jsonl$/, '.batch'), { force: true });
  const cost = scored.judge ? `, judge $${scored.judge.costUsd.toFixed(3)}` : '';
  console.log(`${scored.metrics.passed}/${scored.metrics.cases} passed${cost} → ${out}`);
  return scored;
}

async function score(): Promise<void> {
  const path = positionals[0];
  if (!path || !existsSync(path)) {
    throw new Error('usage: score runs/<run>.jsonl [--no-judge | --batch [--resume <id>]]');
  }
  if (args['no-judge'] && args.batch) throw new Error('--no-judge and --batch exclude each other');
  await scoreFile(path, args['no-judge'] ? 'none' : args.batch ? 'batch' : 'sync', args.out);
}

function report(): void {
  if (!positionals.length) throw new Error('usage: report runs/<a>.scores.json [more…] [--out …]');
  const runs = positionals.map((p) => JSON.parse(readFileSync(p, 'utf8')));
  const md = renderReport(runs);
  if (args.out) {
    writeFileSync(args.out, `${md}\n`);
    console.log(`→ ${args.out}`);
  } else console.log(md);
}

/**
 * B-09 CI smoke evaluation: the 10 smoke cases against Track B, graded by the one-request judge
 * (a batch can take minutes). Exit code 1 when the gate fails. In GitHub Actions the report goes
 * to the job summary.
 */
async function smoke(): Promise<void> {
  const file = await runApi(SMOKE_CASE_IDS, 'smoke');
  process.exitCode = 0; // a run error is judged by the gate below
  const scored = await scoreFile(file, 'sync');
  const gate = smokeGate(scored.metrics, scored.cases);
  const verdict = gate.ok
    ? `Smoke evaluation passed: ${scored.metrics.passed}/${scored.metrics.cases}.`
    : `Smoke evaluation FAILED:\n${gate.reasons.map((r) => `- ${r}`).join('\n')}`;
  console.log(verdict);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## Smoke evaluation (B-09)\n\n${verdict}\n\n${renderReport([scored])}\n`,
    );
  }
  if (!gate.ok) process.exitCode = 1;
}

/** B-09 full run on demand: every runnable case, batch judge, report next to the run. */
async function full(): Promise<void> {
  const file = await runApi();
  const runErrors = process.exitCode === 1;
  process.exitCode = 0;
  const scored = await scoreFile(file, 'batch');
  const out = file.replace(/\.jsonl$/, '.report.md');
  const md = renderReport([scored]);
  writeFileSync(out, `${md}\n`);
  console.log(`report → ${out}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Full evaluation (B-09)\n\n${md}\n`);
  }
  if (runErrors) process.exitCode = 1;
}

const commands: Record<string, () => Promise<void> | void> = { run, score, report, smoke, full };
const fn = command ? commands[command] : undefined;
if (!fn) {
  console.error('usage: pnpm evals run|score|report|smoke|full …');
  process.exitCode = 1;
} else {
  Promise.resolve(fn()).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
