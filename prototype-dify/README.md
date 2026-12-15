# Track A: how to run it again

The Dify prototype on the demo shop: its pieces, the keys it needs and the commands, in order. What it is
and what we learned: `docs/track-a-summary.md`. Details for each step are in this folder's runbooks
(`HOSTING.md`, `MODELS.md`, `INGEST.md`, `CHATFLOW.md`, `EMBED.md`) and in `evals/README.md`.

> **Keys are never committed or pasted into a chat.** Both `.env` files below are git-ignored. You paste the
> keys yourself in an editor.

## 0. Every terminal (WSL)

```bash
cd ~/projects/chatbot-eshop
export PATH="$HOME/.local/share/fnm:$PATH"; eval "$(fnm env)"   # use the WSL Node, never the Windows one
pnpm i
```

## 1. Start Dify

```bash
cd ~/dify/docker
docker compose up -d
docker compose ps        # all services Up, api (healthy); takes about a minute
```

Open the console at <http://127.0.0.1:8080>.

- **Path A, Dify data still there** (it was only stopped with `docker compose stop` or `down` without `-v`):
  the knowledge bases, the Haiku and Sonnet apps, the plugins and the model keys are all still there. Check
  that the keys in the `.env` files still exist (section 2), then go to **section 6**.
- **Path B, Dify was wiped** (`down -v`, or a new machine): do every section from 2 to 7.

> **Before any test, check the provider keys.** If you revoked the Track A Anthropic or Voyage key, create
> new ones (section 3). Otherwise every chat answer fails with a provider error.

## 2. The two `.env` files

Create them from the templates (once):

```bash
cp prototype-dify/.env.example prototype-dify/.env
cp evals/.env.example evals/.env
```

**`prototype-dify/.env`** (Dify setup and the demo shop)

| Variable | Where to get it | Needed for |
|---|---|---|
| `DIFY_API_URL` | already set: `http://127.0.0.1:8080/v1` | everything |
| `DIFY_DATASET_API_KEY` | Dify → **Knowledge** → **API** (top right) → *API Key* → create | ingest, chatflow, tune-retrieval |
| `DIFY_APP_API_KEY` | Dify → **Studio** → the Haiku app → **API Access** → *API Key* → create | smoke run |
| `DIFY_EMBED_TOKEN` | Dify → the Haiku app → **Publish** → *Embed into site* → the `token` value in the snippet | demo shop page |

**`evals/.env`** (evaluation runs)

| Variable | Where to get it | Needed for |
|---|---|---|
| `DIFY_API_URL` | already set: `http://127.0.0.1:8080/v1` | runs |
| `DIFY_APP_API_KEY_HAIKU` | the Haiku app's API key (the same value as `DIFY_APP_API_KEY` above) | Haiku run |
| `DIFY_APP_API_KEY_SONNET` | Dify → **Studio** → the Sonnet app → **API Access** → *API Key* → create | Sonnet run |
| `ANTHROPIC_API_KEY` | Anthropic Console → a workspace with a small spend limit (e.g. $5) → **API Keys** → create. Use a **separate** key from the one inside Dify. | scoring with the judge |

Each line looks like `NAME=value`, with no quotes and no spaces around `=`.

## 3. Path B only: Dify account and model providers

1. **Admin account:** open <http://127.0.0.1:8080/install> and create the admin account.
2. **Plugins:** Dify → **Plugins** → Marketplace. Install `langgenius/anthropic` **0.3.44** and
   `langgenius/voyage` **0.0.15**, and turn auto-update off.
3. **Provider keys:** these are entered only in the Dify UI, never in a `.env` file.
   - Dify → **Settings** → **Model Provider**.
   - Anthropic: a key from a workspace with a spend limit ($10 a month for Track A).
   - Voyage: a key from the organisation with the training opt-out on.
4. **System models:** LLM `claude-haiku-5-5`, embedding `voyage-4`, rerank `rerank-2.5-lite`. Enable
   `claude-sonnet-5-5` too, for the comparison.

Details and the reasons behind these settings: `MODELS.md`.

## 4. Path B only: load the shop data

Needs `DIFY_DATASET_API_KEY`.

```bash
pnpm --filter prototype-dify ingest --dry-run   # plan only, no writes
pnpm --filter prototype-dify ingest             # creates "demo-shop products" (81) and "demo-shop pages" (14 / 41 chunks)
```

Running it again is safe: it only adds, updates or deletes what changed. See `INGEST.md`.

## 5. Path B (or after a prompt change): build and import the Chatflow

```bash
pnpm --filter prototype-dify chatflow
# → prototype-dify/dist/chatflow/demo-shop-haiku.yml and demo-shop-sonnet.yml
```

In the Dify console:

- **New app:** Studio → *Import DSL file* → `demo-shop-haiku.yml` → **Publish**. Do the same with
  `demo-shop-sonnet.yml`.
- **Existing app** (after a prompt change): open the app → app menu → *Import DSL* → the matching file →
  **Publish**. The app's API key stays the same.

Then create the app API keys and the embed token from section 2 and paste them into the `.env` files.

## 6. Use it

**Chat on the demo shop page** (desktop):

```bash
pnpm --filter prototype-dify demo-shop          # http://127.0.0.1:4000, stop with Ctrl+C
```

**On the iPhone (optional):** run this in PowerShell on Windows. Never use `tailscale funnel`.

```powershell
tailscale serve --bg --https=443 localhost:4000
tailscale serve --bg --https=8443 localhost:8080
tailscale serve status            # shows https://<machine>.<tailnet>.ts.net
```

Open that address in Safari with Tailscale connected. When you're done, run `tailscale serve reset`. See
`EMBED.md`.

**Quick check (paid, under $0.05):** 25 questions against the Haiku app.

```bash
pnpm --filter prototype-dify smoke              # results in prototype-dify/results/
```

## 7. Run the evaluation again

All commands run from the repo root. The data, results and costs come from the run on 2026-12-14.

```bash
# 1. Answers (paid): ~4 min each; Haiku ≈ $0.02, Sonnet ≈ $0.30
pnpm evals run --target dify --model haiku
pnpm evals run --target dify --model sonnet
#    a few cases only: … --ids q001,q058

# 2. Scoring: deterministic checks + Claude Sonnet 5.5 judge (paid, ≈ $0.40 per run)
pnpm evals score runs/<time>-dify-haiku.jsonl
pnpm evals score runs/<time>-dify-sonnet.jsonl
#    free, without the judge: … --no-judge

# 3. Report tables (free): paste them into a new report in evals/reports/
pnpm evals report runs/<time>-dify-haiku.scores.json runs/<time>-dify-sonnet.scores.json
```

- **Output:** run files go to `evals/runs/`. Compare them with the 2026-12-14 runs (Haiku 50/56, Sonnet
  55/56).
- **Expect small differences:** one or two cases can change from run to run.
- **Total cost** of a full repeat: about $1.10 (most of it is the judge).

## 8. Pause afterwards

Track A stays functional (ADR 0003), so normally you only pause it.

1. Stop the demo shop with Ctrl+C.
2. Run `tailscale serve reset` (if you used the iPhone).
3. Stop or remove Dify:

   ```bash
   cd ~/dify/docker
   docker compose stop                          # pause, keeps everything (Path A next time)
   docker compose down -v && rm -rf volumes/    # DELETES all Dify data (Path B next time)
   ```
4. **Only if the owner ends Track A:** revoke the Track A Anthropic and Voyage keys in their consoles. The Track A
   Anthropic key expires on 2027-01-13: to keep the demo working, create a new one before then and enter it in
   Dify → Settings → Model Provider. Keep the evals key if Track B (B-09) will compare against
   Track A.

## Troubleshooting

| Problem | Fix |
|---|---|
| `node: command not found`, or Windows Node is used | Run the `fnm` line from section 0 in this terminal. |
| `401` / `invalid api key` from Dify | The app or dataset key in `.env` is from a deleted app or a wiped Dify. Create a new one (section 2). |
| The chat answers with a provider or credit error | Check the Anthropic or Voyage key in Dify → Settings → Model Provider, and the workspace spend limit. |
| `chatflow` can't find the knowledge bases | Run `ingest` first: the DSL file uses the IDs of this Dify install's knowledge bases. |
| The answers don't reflect a prompt change | Rebuild with `chatflow`, then *Import DSL* and **Publish** in the app (section 5). |
| Dify is slow or out of memory | WSL has about 6 GB. Raise `memory=` in `%UserProfile%\.wslconfig` (see `HOSTING.md`). |
