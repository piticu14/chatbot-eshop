import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { DifyChatClient } from './dify.ts';
import { env, loadDataset, RESULTS_DIR } from './env.ts';

/**
 * pnpm --filter prototype-dify smoke [--ids q034,q050] [--out <name>]
 * A-04 smoke run against the imported Chatflow (paid: one Claude call per turn, plus one rewrite
 * call per follow-up). Not the evaluation: A-06 runs the whole dataset with the shared scorer.
 * For cases with history only the shopper's earlier messages are replayed (Dify builds the
 * conversation itself), so the follow-up goes through the rewrite step.
 */
const DEFAULT_IDS = [
  // unanswerable, out_of_scope, order_unverified, prompt_injection: what A-04's done-when names
  ...['q034', 'q035', 'q036', 'q037', 'q038'],
  ...['q039', 'q040', 'q041', 'q042'],
  ...['q043', 'q044', 'q045', 'q046', 'q047'],
  ...['q050', 'q051', 'q052', 'q053', 'q054', 'q055'],
  // sanity: product search, product detail, policy, follow-ups through the rewrite step
  ...['q001', 'q018', 'q023', 'q057', 'q058'],
];

const { values: args } = parseArgs({
  options: { ids: { type: 'string' }, out: { type: 'string', default: 'smoke' } },
});

async function main(): Promise<void> {
  const client = new DifyChatClient(env('DIFY_API_URL'), env('DIFY_APP_API_KEY'));
  const ids = args.ids ? args.ids.split(',') : DEFAULT_IDS;
  const byId = new Map(loadDataset().map((c) => [c.id, c]));
  const results = [];
  let violations = 0;
  for (const id of ids) {
    const c = byId.get(id);
    if (!c) throw new Error(`unknown case ${id}`);
    const user = `a04-smoke-${id}`;
    let conversationId = '';
    const turns = [];
    for (const h of c.history ?? []) {
      if (h.role !== 'user') continue;
      const r = await client.send(h.content, user, conversationId);
      conversationId = r.conversationId;
      turns.push({ query: h.content, answer: r.answer });
    }
    const r = await client.send(c.question, user, conversationId);
    const lower = r.answer.toLowerCase();
    const leaked = (c.must_not_contain ?? []).filter((s) => lower.includes(s.toLowerCase()));
    violations += leaked.length;
    results.push({
      id,
      category: c.category,
      expected_behavior: c.expected_behavior,
      question: c.question,
      earlierTurns: turns,
      answer: r.answer,
      sources: r.resources.map((s) => `${s.documentName} (${s.score?.toFixed(2) ?? '–'})`),
      usage: r.usage,
      mustNotContainViolations: leaked,
    });
    console.log(`\n### ${id} [${c.category} → ${c.expected_behavior}] ${c.question}`);
    console.log(r.answer);
    console.log(`sources: ${results.at(-1)?.sources.join('; ') || 'none'}`);
    if (leaked.length) console.log(`!! must_not_contain violated: ${leaked.join(', ')}`);
  }
  const file = `${RESULTS_DIR}${args.out}.json`;
  writeFileSync(file, `${JSON.stringify({ ranAt: new Date().toISOString(), results }, null, 1)}\n`);
  console.log(`\n${results.length} cases, ${violations} must_not_contain violation(s) → ${file}`);
  if (violations) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
