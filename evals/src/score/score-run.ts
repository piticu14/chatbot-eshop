import type { EvalCase, EvalRunRecord, JudgeVerdict } from '@eshop-chat/contracts';
import type { Shop } from '../shop.ts';
import { type CaseScore, type Metrics, metrics, scoreCase } from './aggregate.ts';
import { type Checks, checkAnswer } from './checks.ts';
import {
  type BatchJudge,
  JUDGE_MODEL,
  type Judge,
  type JudgeResult,
  judgeCostUsd,
} from './judge.ts';

/** How a run is graded: checks only, the one-request judge, or the Batch API judge (B-09). */
export type JudgeMode =
  { kind: 'none' } | { kind: 'sync'; judge: Judge } | { kind: 'batch'; judge: BatchJudge };

/** What produced a run: target, answer models (with counts) and prompt versions. */
export interface RunMeta {
  target: string;
  models: Record<string, number>;
  promptVersions: string[];
}

export interface JudgeUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  batched: boolean;
  costUsd: number;
}

/** The `.scores.json` / `.checks.json` file. */
export interface ScoredRunFile {
  run: string;
  judged: boolean;
  judge: JudgeUsage | null;
  meta: RunMeta;
  metrics: Metrics;
  cases: CaseScore[];
}

export function runMeta(records: EvalRunRecord[]): RunMeta {
  const models: Record<string, number> = {};
  for (const r of records) if (!r.error) models[r.model] = (models[r.model] ?? 0) + 1;
  return {
    target: records[0]?.target ?? 'unknown',
    models,
    promptVersions: [
      ...new Set(records.flatMap((r) => (r.promptVersion ? [r.promptVersion] : []))),
    ],
  };
}

export async function scoreRun(
  run: string,
  records: EvalRunRecord[],
  cases: Map<string, EvalCase>,
  shop: Shop,
  mode: JudgeMode,
  log: (line: string) => void = () => {},
): Promise<ScoredRunFile> {
  const items: { c: EvalCase; r: EvalRunRecord; checks: Checks }[] = records.map((r) => {
    const c = cases.get(r.caseId);
    if (!c) throw new Error(`run has unknown case ${r.caseId}`);
    return { c, r, checks: checkAnswer(c, r, shop) };
  });
  // Answers that failed to run are not graded.
  const gradable = items.filter((i) => !i.r.error);
  const results = new Map<string, JudgeResult>();
  const billed: JudgeResult[] = [];
  if (mode.kind === 'sync') {
    for (const { c, r, checks } of gradable) {
      try {
        results.set(c.id, await mode.judge(c, r, checks));
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        results.set(c.id, { verdict: null, error, inputTokens: 0, outputTokens: 0 });
      }
    }
  } else if (mode.kind === 'batch' && gradable.length) {
    const outcome = await mode.judge(gradable);
    for (const [id, res] of outcome.results) results.set(id, res);
    billed.push(...outcome.superseded);
  }
  billed.push(...results.values());

  const scores: CaseScore[] = items.map(({ c, r, checks }) => {
    const j = results.get(c.id);
    const verdict: JudgeVerdict | null = j?.verdict ?? null;
    const judgeError =
      mode.kind !== 'none' && !r.error && !verdict ? (j?.error ?? 'not graded') : undefined;
    const s = scoreCase(c, r, checks, verdict, judgeError);
    log(`${s.caseId} ${s.pass ? 'pass' : `FAIL ${s.failures.join('; ')}`}`);
    return s;
  });
  const judged = mode.kind !== 'none';
  return {
    run,
    judged,
    judge: judged
      ? {
          model: JUDGE_MODEL,
          inputTokens: billed.reduce((n, b) => n + b.inputTokens, 0),
          outputTokens: billed.reduce((n, b) => n + b.outputTokens, 0),
          batched: mode.kind === 'batch',
          costUsd: Number(judgeCostUsd(billed).toFixed(4)),
        }
      : null,
    meta: runMeta(records),
    metrics: metrics(scores),
    cases: scores,
  };
}
