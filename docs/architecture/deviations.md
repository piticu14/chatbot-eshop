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
| 2026-12-14 | S-03 | `CanonicalProduct` gained `groupId`, `deliveryDays`, `availableFrom`; the feed parser yields one product per feed item instead of nesting `variants` (owner decision A1). Guide §5.1 updated. | Heureka spec (ITEMGROUP_ID), streaming memory limit |
| 2026-12-14 | S-03 | Zboží.cz feeds use the namespace `http://www.zbozi.cz/ns/offer/1.0` and `DELIVERY_DATE = -1` for unknown availability; handled by the Heureka parser. | Zboží.cz / Sklik feed specification |
| 2026-12-14 | S-03 | The JSON feed is NDJSON (one product per line), not a JSON array (owner decision B1). | S-03 plan |
| 2026-12-14 | S-03 | Added rule: parsers throw on input that is not the expected feed (empty, HTML, wrong root, missing columns) so a sync can never delete a catalogue because of an error page. Guide S-03 updated. | S-03 tests |
| 2026-12-14 | S-04 | Claude API data at rest (workspace geo) is US-only; the guide only described inference geo. Recorded in ADR 0004 and data-protection §3.1. | platform.claude.com data residency |
| 2026-12-14 | S-04 | Voyage AI uses API inputs for training by default (opt-out needed, future data only) and publishes no DPA. Added: opt-out required before A-02 (guide A-02 updated); DPA or self-hosted BGE-M3 before B-13. | voyageai.com/privacy, Voyage FAQ |
| 2026-12-14 | S-04 | New env var `ANTHROPIC_INFERENCE_GEO` (guide §11.4 updated). | ADR 0004 |
| 2026-12-14 | A-01 | Track A hosting is a local self-hosted Dify 1.21.0 (WSL2 Docker, loopback only) instead of the Dify Cloud default or a 16 GB VM; owner decision. Guide A-01 and D-09 row updated; ADR 0003 and 0006. | Owner decision |
| 2026-12-14 | A-01 | Dify 1.21.0 configuration differs from older docs: defaults live in `docker/envs/**/*.defaults`, root `.env` overrides; `EXPOSE_PLUGIN_DEBUGGING_PORT` must be a bare port (loopback via compose override); `DIFY_AGENT_SERVER_SECRET_KEY` must be base64url of 32 bytes. Recorded in `prototype-dify/HOSTING.md`. | Dify 1.21.0 `docker/README.md`, API/agent config validation |
| 2026-12-14 | A-02 | Dify's Anthropic plugin 0.3.44 has no `inference_geo` setting; requests use the workspace default (global). The Track A workspace's data-at-rest geo is United States. Recorded in data-protection §3.1. | Plugin source `models/anthropic/models/llm/llm.py` |
| 2026-12-14 | A-02 | Voyage has no hard spend limit, only a budget alert; D-12 only assumed one for Claude. ADR 0006 updated. | Voyage dashboard (owner) |
| 2026-12-14 | A-03 | One Dify document per product instead of several cards per category document: the grouping existed for Dify Cloud's 500-document limit, which a self-hosted Dify does not have (81 products). Citations then name the product. Guide A-03 updated. | A-01 hosting decision; Dify 1.21.0 |
| 2026-12-14 | A-03 | Dify's fixed-separator splitter does not merge pieces, so "General, `\n\n`" makes every paragraph and heading its own chunk. Pages use one chunk per section via a custom separator; sync state lives in Dify document metadata. | Dify 1.21.0 `core/rag/splitter/fixed_text_splitter.py` |
| 2026-12-14 | A-04 | A Dify 1.21.0 Knowledge Retrieval node has a single `top_k`; in multiple-retrieval mode each knowledge base uses its own stored settings. "Top-k 8, rerank to 5" is implemented as top-k 8 per knowledge base (A-03 settings) and node top-k 5 after reranking the merged candidates. Guide A-04 updated. | Dify 1.21.0 `services/knowledge/retrieval/candidate_search.py` |
| 2026-12-14 | A-05 | The demo shop is not a hosted site but the fixture pages served locally with the embed snippet added while serving; the phone test goes over Tailscale Serve (tailnet only) instead of a public URL, because Track A's Dify is loopback-only (A-01). Guide A-05 and `prototype-dify/HOSTING.md` updated. | Owner decision |
