# Document map – which file is valid for what

Updated 14 Dec 2026. Reason: the product changed on 8 Dec 2026 from an **internal employee assistant inside a Laravel admin**
to a **standalone multi-tenant SaaS for shoppers on many e-shops**, but the older documents were never aligned.
Guide v2 resolves this. The original files stay unchanged in `brief/` as history.

| File | Status | Use it for |
|---|---|---|
| `docs/ChatBot-Implementation-Guide-v2.md` | **Authoritative** | All implementation work, decisions (§2), steps, costs, acceptance |
| `CLAUDE.md` | **Authoritative** | Working rules for Claude Code |
| `brief/ChatBot-Language-and-Stack.md` | **Valid** (reference) | Stack and library choices (§5), multi-tenant design rules (§5.4), integration model and adapter contract (§5.6). Its §8 change list is implemented in guide v2. |
| `brief/how-it-works-deck.pdf` | **Valid** (communication) | Explaining the product. Slide 8 cost table uses the old employee profile; use guide v2 §9 instead. Placeholders `[PRO CLIENT]`, `[product]`, `[owner of answer quality]` are still open. |
| `brief/archive/ChatBot-Implementation-Guide.md` (v1) | **Superseded** | History. Reusable parts were copied into guide v2: price list, non-negotiable rules, evaluation approach, Dify lessons. |
| `brief/archive/ChatBot.md` (Czech original) and `brief/archive/ChatBot.en.md` | **Superseded** | History of the original idea (variants A = Dify, B = custom service; internal assistant on Laravel). |

## What changed from the old documents

| Topic | Old (ChatBot.md, guide v1) | Now (guide v2) |
|---|---|---|
| Users | Logged-in employees of one company | Anonymous shoppers + customers verified by the shop; merchants in a dashboard |
| Backend | Existing Laravel app | TypeScript monorepo (Hono API, worker, widget, dashboard) |
| Variant A (Dify) | Benchmark, possibly production | Short prototype on one demo shop only (Dify licence forbids multi-tenant use without a commercial licence) |
| Variant B | Python/FastAPI beside Laravel | The product, in TypeScript |
| Permissions | Employee groups (`acl_groups`), Dify per-level apps | Tenant isolation (RLS + mandatory `tenantId`), visitor JWT, origin allowlist |
| Data | Company documents | Product feeds, crawled policy pages, platform APIs, order-lookup webhook |
| Costs | Per 100/1,000/10,000 employees | Per answer and per shop (guide v2 §9) |
| Step S-01 | "Discover the existing Laravel app" | "Repository, ADRs and document map" – there is no existing app |
| Guide updates | v1 §10.2.5 said "update this guide" while `brief/` was read-only | Guide v2 lives in `docs/` and is updated in PRs; `brief/` stays read-only; differences logged in `docs/architecture/deviations.md` |
