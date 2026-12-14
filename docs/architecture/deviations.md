# Deviations from the implementation guide

When live documentation, recorded fixtures or reality differ from `docs/ChatBot-Implementation-Guide-v2.md`,
the guide is updated in the same PR and one line is added here (guide v2 §11.3).

| Date | Step | What differed | Source |
|---|---|---|---|
| 2026-12-14 | S-01 | S-01 lists ADRs 0001–0005, but its "Done when" requires every decision in §2 to be recorded. D-06 was added to ADR 0003; D-09 – D-14 got a new ADR 0006. Guide S-01 updated. | Guide v2 §2, §6 S-01 |
| 2026-12-14 | S-01 | Superseded files are in `brief/archive/`, not directly in `brief/`. References in `CLAUDE.md` and `docs/DOCUMENT-MAP.md` fixed. | Repository listing |
| 2026-12-14 | S-02 | Dataset schema extended beyond the §5.5 examples (`expected_behavior`, `history`, `customer`, richer `constraints`, `notes`). Guide §5.5 updated. | `packages/contracts/src/evals.ts` |
| 2026-12-14 | S-02 | §5.5 example q041 uses `must_not_contain: ["discount code"]`, which a correct refusal would also contain. Dataset uses `FREE90` and a system-prompt canary instead. | Dataset review |
| 2026-12-14 | S-02 | Fixture domains use the reserved `.example` TLD (`demo-shop.example`) instead of `demo-shop.cz`, which could be a real domain; no real brand or material trademarks. | RFC 2606 |
