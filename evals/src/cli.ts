import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  type EvalCase,
  type EvalRunRecord,
  EvalRunRecordSchema,
  type JudgeVerdict,
  TRACK_B_ONLY_CATEGORIES,
} from '@eshop-chat/contracts';
import { difyTransport, runCase } from './runners/dify.ts';
import { type CaseScore, type Metrics, metrics, scoreCase } from './score/aggregate.ts';
import { checkAnswer } from './score/checks.ts';
import { renderReport } from './score/report.ts';
import { assistantFacts, loadDataset, loadShop } from './shop.ts';

/**
 * pnpm evals run --target dify --model haiku|sonnet [--ids q001,q002]
 * pnpm evals score runs/<run>.jsonl [--no-judge]
 * pnpm evals report runs/<a>.scores.json [runs/<b>.scores.json …]
 *
 * `run` and the judge call paid APIs (Dify → Claude; Claude for the judge). Tests never do.
 */
const RUNS = fileURLToPath(new URL('../runs/', import.meta.url));

const [command, ...rest] = process.argv.slice(2);
const { values: args, positionals } = parseArgs({
  args: rest,
  allowPositionals: true,
  options: {
    target: { type: 'string', default: 'dify' },
    model: { type: 'string', default: 'haiku' },
    ids: { type: 'string' },
    'no-judge': { type: 'boolean', default: false },
  },
});

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Set ${name} in evals/.env (see .env.example)`);
  return v;
}

const readRun = (path: string): EvalRunRecord[] =>
  readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => EvalRunRecordSchema.parse(JSON.parse(l)));

function casesFor(target: string): EvalCase[] {
  const ids = args.ids?.split(',');
  return loadDataset().filter(
    (c) =>
      (ids ? ids.includes(c.id) : true) &&
      (target === 'dify'
        ? !TRACK_B_ONLY_CATEGORIES.includes(c.category) && c.site === 'demo'
        : true),
  );
}

async function run(): Promise<void> {
  if (args.target !== 'dify') throw new Error('only --target dify exists until B-09');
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

async function score(): Promise<void> {
  const path = positionals[0];
  if (!path || !existsSync(path)) throw new Error('usage: score runs/<run>.jsonl [--no-judge]');
  const records = readRun(path);
  const byId = new Map(loadDataset().map((c) => [c.id, c]));
  const shop = loadShop('demo');
  const judge = args['no-judge']
    ? undefined
    : await import('./score/judge.ts').then(async (m) => {
        const { default: Anthropic } = await import('@anthropic-ai/sdk');
        return m.claudeJudge(
          new Anthropic({ apiKey: env('ANTHROPIC_API_KEY') }),
          assistantFacts('demo'),
        );
      });
  const scores: CaseScore[] = [];
  let judgeIn = 0;
  let judgeOut = 0;
  for (const r of records) {
    const c = byId.get(r.caseId);
    if (!c) throw new Error(`run has unknown case ${r.caseId}`);
    const checks = checkAnswer(c, r, shop);
    let verdict: JudgeVerdict | null = null;
    let judgeError: string | undefined;
    if (judge && !r.error) {
      try {
        const j = await judge(c, r, checks);
        verdict = j.verdict;
        judgeError = j.error;
        judgeIn += j.inputTokens;
        judgeOut += j.outputTokens;
      } catch (err) {
        judgeError = err instanceof Error ? err.message : String(err);
      }
    }
    const s = scoreCase(c, r, checks, verdict, judgeError);
    scores.push(s);
    console.log(`${s.caseId} ${s.pass ? 'pass' : `FAIL ${s.failures.join('; ')}`}`);
  }
  const m: Metrics = metrics(scores);
  const out = path.replace(/\.jsonl$/, args['no-judge'] ? '.checks.json' : '.scores.json');
  writeFileSync(
    out,
    `${JSON.stringify(
      {
        run: basename(path),
        judged: !args['no-judge'],
        judge: args['no-judge']
          ? null
          : { model: 'claude-sonnet-5-5', inputTokens: judgeIn, outputTokens: judgeOut },
        metrics: m,
        cases: scores,
      },
      null,
      1,
    )}\n`,
  );
  console.log(`${m.passed}/${m.cases} passed → ${out}`);
}

function report(): void {
  if (!positionals.length) throw new Error('usage: report runs/<a>.scores.json [more…]');
  const runs = positionals.map((p) => JSON.parse(readFileSync(p, 'utf8')));
  console.log(renderReport(runs));
}

const commands: Record<string, () => Promise<void> | void> = { run, score, report };
const fn = command ? commands[command] : undefined;
if (!fn) {
  console.error('usage: pnpm evals run|score|report …');
  process.exitCode = 1;
} else {
  Promise.resolve(fn()).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
