# Architecture Decision Records

Each ADR records one decision: context, decision, alternatives, consequences.
Open decisions from guide v2 §2 use the stated default and are marked **`ASSUMPTION:`**
until the product owner decides. When a decision changes, add a new ADR that supersedes
the old one (or update the status line); do not silently rewrite history.

| ADR | Title | Guide decisions | Status |
|---|---|---|---|
| [0001](0001-product-and-users.md) | Product and users | D-01, D-02, D-07, D-08 | Accepted |
| [0002](0002-language-and-stack.md) | Language and stack | D-03 | Accepted |
| [0003](0003-two-tracks.md) | Two tracks: Dify prototype and TypeScript product | D-04, D-06 | Accepted (D-06 is an assumption) |
| [0004](0004-llm-provider-and-data.md) | LLM provider and data sent to it | D-05 | Accepted |
| [0005](0005-tenancy-model.md) | Tenancy model | §4.3 rules 1–2 | Accepted |
| [0006](0006-delivery-and-operations-defaults.md) | Delivery and operations defaults | D-09 – D-14 | Accepted with assumptions |
| [0007](0007-search-index.md) | Search index | B-06 | Accepted |
| [0008](0008-agent-tools-and-routing.md) | Agent, tools and model routing | B-07 | Accepted |
| [0009](0009-guardrails-budgets-and-latency.md) | Guardrails, budgets and first-answer latency | B-08, D-12 | Accepted with assumptions |
| [0010](0010-evaluation-automation.md) | Evaluation automation | B-09 | Accepted |
| [0011](0011-orders-and-customer-identity.md) | Orders and customer identity | B-10 | Accepted |
| [0012](0012-observability.md) | Observability: logs, traces, metrics and alerts | B-11 | Accepted with assumptions |
| [0013](0013-merchant-dashboard.md) | Merchant dashboard: accounts, onboarding and the merchant API | B-12 | Accepted with assumptions |
| [0014](0014-retention-and-shop-deletion.md) | Retention and shop deletion | data-protection §5, §7 | Accepted with assumptions |

## Coverage of guide v2 §2

| Decision | Status in guide | Where |
|---|---|---|
| D-01 Users | Decided | 0001 |
| D-02 Product shape | Decided | 0001 |
| D-03 Language and stack | Decided | 0002 |
| D-04 Tracks | Decided | 0003 |
| D-05 Data to the Claude API | Decided 2026-12-14 | 0004 |
| D-06 Demo shop | Open | 0003 (`ASSUMPTION:`) |
| D-07 Languages | Decided (default) | 0001 |
| D-08 Actions | Decided (default) | 0001 |
| D-09 Hosting | Open | 0006 (`ASSUMPTION:`) |
| D-10 Quality owner | Decided 2026-12-14 | 0006 |
| D-11 Pricing | Open, not blocking until B-14 | 0006 (`ASSUMPTION:`) |
| D-12 Budget | Open | 0006, 0009 (`ASSUMPTION:` per-tenant and per-answer defaults) |
| D-13 Platform order | Decided | 0006 |
| D-14 Repository | Decided (default) | 0006 |

## Template

```markdown
# NNNN Title

- Status: Proposed | Accepted | Superseded by NNNN
- Date: YYYY-MM-DD
- Decisions: D-xx

## Context
## Decision
## Alternatives considered
## Consequences
```
