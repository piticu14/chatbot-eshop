# Track A models: Dify providers (A-02)

Set up by the owner in the Dify console on 2026-12-14; checked read-only against Dify's database (no key
values read). Hosting: `HOSTING.md`.

## Providers and plugins

| | Anthropic | Voyage AI |
|---|---|---|
| Dify plugin | `langgenius/anthropic` **0.3.44** (Marketplace) | `langgenius/voyage` **0.0.15** (Marketplace) |
| Plugin checksum | `04229a41…6459c525` | `bf34703e…a542011f` |
| Auto-update | Off for model plugins (`disabled`) | same |
| Credential in Dify | `track-a-dev` | `track-a-dev` |
| Key | Workspace-scoped to `chatbot-track-a`, **expires 2027-01-13** | Project-scoped |
| Spend control | Workspace $10/month (alert $5); org limit $10 (alert $5); auto-reload off | **Alert only** ($1); Voyage has no hard cap |
| Data protection | Inference geo global (workspace default; the plugin sends none); data at rest: US | Training opt-out ON (organisation-wide, irreversible), zero-day retention |

The keys are stored only in Dify (encrypted in its database). They are not in any `.env` file or this repository.

## Models

| Use | Model | System default |
|---|---|---|
| Answers, question rewriting | `claude-haiku-5-5` | ✔ (LLM) |
| Answers (comparison in A-06) | `claude-sonnet-5-5` | |
| Embeddings | `voyage-4` | ✔ |
| Rerank | `rerank-2.5-lite` | ✔ |

**Open:** `claude-opus-5-5` is still enabled in Dify (found in the A-02 check). Nothing uses it; the owner
turns it off in the console. Every other model is disabled.

What the plugin handles for the 5.5 models (checked in its source): sampling parameters are not sent;
thinking is adaptive (Sonnet 5.5 is switched off with `between_tools`, not `disabled`); effort, thinking display and prompt-caching options
are exposed as model parameters in Chatflow nodes.

## Done-when tests (owner, 2026-12-14)

All test data was synthetic. The throwaway app and knowledge base were deleted afterwards.

1. **Czech prompt:** Haiku 5.5 and Sonnet 5.5 both answered a Czech prompt in a throwaway Chatflow preview.
2. **Embedding and retrieval:** `evals/fixtures/demo-shop/vraceni-zbozi.html`, General chunking (1024 / 50
   overlap), High Quality index, Hybrid Search + `rerank-2.5-lite`, top-k 3. Query
   *"do kolika dnů můžu vrátit zboží?"*:
   - #1 the e-shop 30-day return rule, score 0.91 (correct)
   - #2 the in-store 14-day rule, score 0.87: a close distractor to keep in the evaluation (A-06)

## Next

- A-03 needs a Dify **dataset API key**: ask the owner then. It goes into an untracked local `.env`.
- Rotate the Anthropic key before 2027-01-13 if Track A is still running.
