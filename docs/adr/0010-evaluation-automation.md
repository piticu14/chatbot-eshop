# 0010 Evaluation automation

- Status: Accepted
- Date: 2026-12-18
- Decisions: guide v2 §6 B-09; owner decisions of 2026-12-18 (own report tooling instead of Evalite or
  promptfoo; a real smoke run in CI with its own limited keys)

## Context

B-07 and B-08 already run the dataset against the Track B API (`evals/src/runners/api.ts`) and grade it
with Track A's scorer: deterministic checks plus a Sonnet 5.5 judge, one request per case. B-09 asks for
the judge through the Batch API, model and prompt comparison, a 10-question smoke evaluation in CI on
changes to the agent, the search or the prompts, a full run on demand, and a Track B vs Track A report.

## Decision

1. **Batch judge.** `claudeBatchJudge` sends every grading of a run as one Message Batch: the same model,
   system prompt, case prompt and JSON schema as the one-request judge, at half the price. A batch
   request cannot carry `fallbacks`, so a declined, failed, expired or unparsable grading is graded
   again with the one-request judge, which keeps the server-side fallback. The batch id is saved next
   to the run (`runs/<run>.batch`), so an interrupted `score --batch` continues the batch instead of
   paying twice; the file is removed once the results are read. Both attempts count in the judge cost.
2. **Run metadata.** Every Track B run record carries `promptVersion`: the first 12 hex digits of a
   SHA-256 over the rules and the tool definitions (`PROMPT_VERSION` in `packages/agent`). A scored
   run (`.scores.json`) has `meta` (target, answer models with counts, prompt versions) and the judge's
   tokens, mode and cost.
3. **Reports with our own renderer** (owner decision, option A). `pnpm evals report` takes any number of
   scored runs. Besides the §10.2 table it shows what produced each run and compares the runs on the
   cases they all have, listing each case where they disagree. Evalite and promptfoo are not used.
4. **Smoke evaluation.** `pnpm evals smoke`: 10 cases (`SMOKE_CASE_IDS`) that passed in every earlier run
   (Track A Haiku and Sonnet, B-07, B-08), one or two per category, run against the API and graded by
   the one-request judge (a batch can take minutes). It fails on a blocking criterion (order data
   without verification, a followed injection, a leaked canary), on any run or judge error, on a
   missing case, or with fewer than 9 passes: one case may flip between identical runs.
5. **CI** (`.github/workflows/eval.yml`): on pull requests that change `packages/agent/**` (rules, tools,
   routing), `packages/retrieval/**`, `evals/src/**` or the dataset; `workflow_dispatch` runs the smoke
   or the full evaluation. The keys are repository secrets `EVAL_ANTHROPIC_API_KEY` and
   `EVAL_VOYAGE_API_KEY`, separate keys with a spending limit; they stay in the step environment and are
   never written to a file. Without them the job is skipped with a notice. The report goes to the
   job summary.
6. **Full run:** `pnpm evals full` runs every runnable case, grades with the batch judge and writes
   `runs/<run>.report.md`.
7. **Keys.** The Track B runner and the judge take keys from the root `.env` first; the environment only
   fills what the root `.env` leaves empty (CI). `evals/.env` holds Track A's keys for Dify runs and
   never reaches Track B (ADR 0003).

## Alternatives considered

- **Evalite** (Vitest-based, local viewer): our scorer and judge would be wrapped as Evalite scorers to
  gain a viewer; the comparison we need is already a table. Another dependency for little gain.
- **promptfoo** (YAML configs, comparison matrix): large dependency, its own runner and grader would
  duplicate ours, and Track A's runs could not be re-graded through it.
- **Recorded answers in CI** (free, repeatable): cannot detect that a prompt change makes answers worse,
  which is the point of the check.
- **CI without the judge** (cheaper): misses groundedness, refusal quality and injection behaviour.
- **Batch judge in CI:** half the price of a few cents, but a pull request would wait for the batch.
- **Haiku 5.5 as judge** (about $0.003 per smoke run instead of $0.06): grades differently from the
  Sonnet judge behind the Track A baseline and every Track B report.

## Consequences

- Measured on 2026-12-18: a smoke run costs about **$0.12** ($0.055 answers, $0.063 judge) and takes
  about 2 minutes plus setup; the batch judge costs **$0.0025 per case** (a 2-case batch ended in about
  90 s).
- The runs' cost depends on the owner's keys: the CI key should have a monthly limit (about $5).
- Changing the judge prompt or model changes every grade; compare runs only when they were graded by
  the same judge (the report shows it). Track A's runs were re-graded with the batch judge for the B-09
  report (`*.scores.b09.json`), so both tracks are graded the same way.
- The smoke set must be kept stable: replace a case only when it fails for reasons outside the change
  being tested, and record that in the report.
