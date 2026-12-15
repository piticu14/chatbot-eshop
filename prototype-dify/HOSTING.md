# Track A hosting: local self-hosted Dify (A-01)

Owner decision, 2026-12-14: Track A runs Dify **self-hosted in Docker on the owner's workstation (WSL2)**,
reachable on loopback only. See ADR 0003 ("A-01 hosting") and ADR 0006 (D-09).

| | |
|---|---|
| Release | Dify `1.21.0` (tag commit `2f409bc9`), never `latest` |
| Checkout | `~/dify` (outside this repository; nothing from it is committed here) |
| Console | <http://127.0.0.1:8080> (first run: `/install` to create the admin account) |
| Service API (A-03, A-06) | `http://127.0.0.1:8080/v1` |
| Published ports | `127.0.0.1:8080` (HTTP), `127.0.0.1:8443` (HTTPS, unused), `127.0.0.1:5003` (plugin debugging) |
| Compose profiles | `weaviate,postgresql,collaboration` (Dify defaults) |

## Configuration (in `~/dify/docker`, not in git)

**`.env`** (mode `600`): every well-known default secret in the 1.21.0 templates is replaced with a fresh
random value. Names only:
`SECRET_KEY`, `DB_PASSWORD`, `REDIS_PASSWORD`, `WEAVIATE_API_KEY` = `WEAVIATE_AUTHENTICATION_APIKEY_ALLOWED_KEYS`,
`SANDBOX_API_KEY` = `CODE_EXECUTION_API_KEY`, `PLUGIN_DAEMON_KEY`, `PLUGIN_DIFY_INNER_API_KEY`,
`DIFY_AGENT_API_TOKEN`, `DIFY_AGENT_SERVER_SECRET_KEY`, `DIFY_AGENT_LOCAL_SANDBOX_AUTH_TOKEN`.
`EXPOSE_NGINX_PORT=8080`, `EXPOSE_NGINX_SSL_PORT=8443`, `EXPOSE_PLUGIN_DEBUGGING_PORT=5003`.

Values are `openssl rand -hex 32`, except `DIFY_AGENT_SERVER_SECRET_KEY`, which must be **base64url of exactly
32 bytes** (`openssl rand 32 | base64 | tr '+/' '-_' | tr -d '=\n'`); a hex value makes `agent_backend`
crash-loop.

**`docker-compose.override.yaml`**: loopback binding. Do not put `127.0.0.1:` into `EXPOSE_*_PORT`: the API
reuses `EXPOSE_PLUGIN_DEBUGGING_PORT` as `PLUGIN_REMOTE_INSTALL_PORT` and refuses a `host:port` value. `!override`
replaces the upstream port lists instead of appending to them.

```yaml
services:
  nginx:
    ports: !override
      - "127.0.0.1:${EXPOSE_NGINX_PORT:-8080}:${NGINX_PORT:-80}"
      - "127.0.0.1:${EXPOSE_NGINX_SSL_PORT:-8443}:${NGINX_SSL_PORT:-443}"
  plugin_daemon:
    ports: !override
      - "127.0.0.1:${EXPOSE_PLUGIN_DEBUGGING_PORT:-5003}:${PLUGIN_DEBUGGING_PORT:-5003}"
```

## Image digests (pulled 2026-12-14)

The upstream compose file uses `:latest` for nginx, squid and busybox; their digests are recorded here.

| Image | Digest |
|---|---|
| langgenius/dify-api:1.21.0 | `sha256:9b695216a19781423c88a1498d9e8350139d510e7ec47e74ffc234d242c6300a` |
| langgenius/dify-web:1.21.0 | `sha256:43a5d1243e7aa8e15b0e4dab0b7d4ad8fafb12b0da604bd1e306371de52aa8d0` |
| langgenius/dify-agent-backend:1.21.0 | `sha256:ea2e9e4677b2072f4cd5e0bd8a85264e2d7ac1d1181fea8233b35f981d20cc6f` |
| langgenius/dify-agent-local-sandbox:1.21.0 | `sha256:383ff3fd9375e8c2701acccc4249f6e800ca6953d8a2cda890bed731977b6b26` |
| langgenius/dify-plugin-daemon:0.6.17-local | `sha256:3dab8af5bfe6182f7f79b96e7014ba34b0f7814ddc134247b85aa37a7a24d57f` |
| langgenius/dify-sandbox:0.2.15 | `sha256:750e1111426ef31a9217b81c98cccfb750f17b182af3221102e420afa9f0928e` |
| cr.weaviate.io/semitechnologies/weaviate:1.39.13 | `sha256:ad2b986bbe4666fbd5302a5ee0cc6c74a048c4c769198d46147ea232d46a2dd8` |
| postgres:15-alpine | `sha256:d8b7ec839863b06e7767043b78fe457abac4a467d515669f33db72fa6a232f0d` |
| redis:6-alpine | `sha256:3f9c6e23ed6bea3b41d0ef709fc164c1a0b7c00d5a21a60e0e9c33ada5496881` |
| nginx:latest | `sha256:de707b1306d43065f013aa76e07e2730dc380dd813e45cfd4d36a3cd54fc195d` |
| ubuntu/squid:latest | `sha256:6a097f68bae708cedbabd6188d68c7e2e7a38cedd05a176e1cc0ba29e3bbe029` |
| busybox:latest | `sha256:a46257e06c82ad85242d0d38077d0a52d9896389ca60a1a59d3463db586e5fa4` |

## Operate

```bash
cd ~/dify/docker
docker compose up -d                       # start
docker compose ps                          # all services Up; api (healthy)
curl -s http://127.0.0.1:8080/console/api/setup
docker compose stop                        # pause, keeps data
docker compose down -v && rm -rf volumes/  # DELETES all Dify data; only if the owner decides to end Track A
```

## Limits and open points

- **Memory:** WSL2 has ~5.9 GB; the idle stack uses ~3.5 GB. If ingestion or evals hit OOM, raise `memory=` in
  `%UserProfile%\.wslconfig` (owner action).
- **No TLS, no public URL:** fine for A-02 – A-04 and A-06 (all local). A-05 (owner decision): the iPhone
  reaches the demo page and Dify through **Tailscale Serve** on Windows (tailnet only, HTTPS, never Funnel):
  `https://<machine>.<tailnet>.ts.net` → `localhost:4000`, `:8443` → `localhost:8080`. Off with
  `tailscale serve reset`. Details: `EMBED.md`.
