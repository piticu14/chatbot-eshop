# E-shop AI Chatbot

A multi-tenant chat assistant for shoppers on independent e-shops. Specification:
`docs/ChatBot-Implementation-Guide-v2.md`. Working rules: `CLAUDE.md`.

- **Track B** (`apps/`, `packages/`): the product. This README covers it.
- **Track A** (`prototype-dify/`): the finished Dify prototype. Optional, see [below](#track-a-dify-optional).

## Set up a new PC

### 1. Install the tools (once)

On Windows, do everything inside WSL2 (Ubuntu), and keep the project in the Linux home folder, not under `/mnt/c`.

- **Docker Desktop**, with WSL integration turned on for Ubuntu (Settings → Resources → WSL integration).
- **Git for Windows**, which lets WSL sign in to GitHub through the browser.
- **In WSL: Node 26 and pnpm 12.29.0:**

```bash
sudo apt-get update && sudo apt-get install -y git curl unzip libatomic1
curl -fsSL https://fnm.vercel.app/install | bash
exec bash                      # reload the shell so fnm is found
fnm install 26 && fnm default 26
npm install -g pnpm@12.29.0
node -v && pnpm -v             # v26.x and 12.29.0
```

If `which node` shows a path under `/mnt/c`, it is the Windows Node. Run `eval "$(fnm env)"` and check again.

### 2. Get the code

```bash
git config --global user.name "Your Name"
git config --global user.email "you@example.com"
git config --global credential.helper "/mnt/c/Program\ Files/Git/mingw64/bin/git-credential-manager.exe"

mkdir -p ~/projects && cd ~/projects
git clone <repository URL> chatbot-eshop
cd chatbot-eshop
git switch feat/b-06-indexing-retrieval   # the newest work, until it is merged into main
```

### 3. Configure and start

```bash
pnpm i
cp .env.example .env
pnpm --filter api keys            # fills the empty token and encryption keys in .env
docker compose -f infra/docker-compose.yml up -d --wait
pnpm --filter @eshop-chat/db migrate
pnpm --filter @eshop-chat/db seed
```

No paid API keys are needed: answers come from a fake model until step B-07, and without `VOYAGE_API_KEY`
the search index uses a fake embedder (fine for the demo, meaningless for quality).

### 4. Check that it works

```bash
pnpm turbo build test lint typecheck   # everything should pass
pnpm demo                              # then open http://127.0.0.1:5173
```

The demo shop opens with the chat widget, which gives fake answers. Stop it with `Ctrl+C`.

## Every day

```bash
cd ~/projects/chatbot-eshop
git pull
pnpm i
docker compose -f infra/docker-compose.yml up -d --wait
pnpm --filter @eshop-chat/db migrate
```

| Command | What it does |
|---|---|
| `pnpm demo` | Demo shop with the widget on http://127.0.0.1:5173 |
| `pnpm demo:sync` | Loads the demo shop's products and pages through the real sync, then indexes them |
| `pnpm --filter worker index --site pk_live_demo_local` | Updates a site's search index now (`--rebuild`: every item again) |
| `pnpm --filter evals retrieval` | Measures search recall@5 on the demo shop (needs `VOYAGE_API_KEY`, about a cent) |
| `pnpm --filter <app> dev` | Runs one app: `api` (8787), `worker`, `widget` (5173), `dashboard` (5174) |
| `pnpm turbo build test lint typecheck` | All checks (Docker services must be running) |
| `pnpm e2e` | Widget browser tests in Docker (the first run downloads a large image) |
| `docker compose -f infra/docker-compose.yml stop` | Stops the databases and keeps their data |

## Switching between PCs

Before you leave a PC, commit and push. On the other one, run `git pull` before you start.

Git does **not** carry over:

- **`.env` files.** Create them on each PC. Never commit them.
- **Database contents.** Each PC has its own. If you ever copy a database, copy `SECRETS_ENCRYPTION_KEY` from
  `.env` too, or the stored source settings can't be read.
- **Dify** and its data.

## Problems

| Problem | Fix |
|---|---|
| `Cannot connect to the Docker daemon` | Start Docker Desktop and check its WSL integration |
| Wrong Node version, or a path under `/mnt/c` | `eval "$(fnm env)"`, then `fnm use` in the project folder |
| A port is already in use | Free it: 5173, 8787, 15432, 16379 or 16333 |
| `node: … libatomic.so.1` | `sudo apt-get install -y libatomic1` (Node 26 needs it) |
| Tests can't connect to Postgres or Redis | `docker compose -f infra/docker-compose.yml up -d --wait` |

## Track A (Dify), optional

Not needed for the product. To run the prototype on a new PC, install Dify as described in
`prototype-dify/HOSTING.md`, then follow **Path B** in `prototype-dify/README.md`. It needs new Anthropic and Voyage
API keys with a spend limit.
