# Staging bootstrap and smoke test

Status: proposed
Owner: DevOps (AG-015-20)

Proof that the private staging stack ([`docker-compose.staging.yml`](../../docker-compose.staging.yml), [`Caddyfile.staging`](../../Caddyfile.staging)) boots from a clean checkout, plus the one command that repeats the proof. It uses throwaway secrets, no Stripe and no server: it deploys nothing and costs nothing. The real VM procedure stays in the [staging runbook](staging-runbook.md).

## Run it
Needs Docker with Compose v2 (daemon running), `curl`, `openssl`, free ports 8000, 9000 and 8025 on 127.0.0.1, and internet for the image builds (npm, Docker Hub, Google Fonts for `next/font`).
```
scripts/ops/staging_smoke.sh            # about 2.5 min warm, 6 min cold; removes everything afterwards
scripts/ops/staging_smoke.sh --keep     # leave the stack running to click through it
scripts/ops/staging_smoke.sh --skip-build   # reuse the backend :smoke image (storefront is always rebuilt: it bakes in the per-run key)
```
Behind a TLS-intercepting proxy, pass its CA: `DOCKER_EXTRA_CA=/path/ca.pem scripts/ops/staging_smoke.sh`. Exit 0 and the last line `STAGING SMOKE OK` mean every check passed; any failure prints `FAIL` lines and exits 1. The stack runs as compose project `ac-smoke`, so it never touches a real `autocommerce-staging` project.

## What it does
1. Builds both images from the checkout (`apps/backend/Dockerfile`, `apps/storefront/Dockerfile`).
2. Copies the compose and Caddy files to a temp dir and generates random secrets and env files from the templates in [`staging/`](staging/) (no Stripe values).
3. Starts Postgres and Redis, runs `medusa db:migrate`, then the demo seed twice. The seed makes two stores (below); the second run must create nothing and print the same two publishable keys.
4. Builds the storefront with that key, starts all seven services with `up --wait` (mail profile on) and checks them.
5. Checks: `/health`, `GET /ready` (200, database ok, `x-request-id` header), Store API regions (Nederland and Deutschland) and products, per-store catalogue and prices (store 1: all 7 published demo products; store 2: its own 5, with prices 10 % higher), admin `/app`, storefront `/nl` and `/de`, mail catcher UI, worker log "Server is ready", restart count 0, Caddyfile validates with the pinned Caddy image.
6. Container hardening checks (B131-04): non-root, code not writable, no secrets in layers, read-only root fs, log rotation, memory and pids limits. Details: [container-hardening.md](container-hardening.md). Behind a local egress proxy add `DOCKER_BUILD_PROXY=http://127.0.0.1:<port>`.

## Evidence (cloud container, 2026-12-12, main 835b0ba, Docker 29.9.3, amd64)
Run with `DOCKER_EXTRA_CA` set: **25 passed, 0 failed, `STAGING SMOKE OK`** (AG-015-22 two-store run on b166340; the /ready checks were later adapted to the AG-015-10 response shape on wave 2c and not re-run cold). Cold backend build 2 min, storefront build 1 min, migrations 23 s. This is agent-reported evidence from one run; the Docker daemon had to be started by hand (`dockerd &`) in the container. Not covered: Arm, Stripe checkout and webhooks, backups, a real VM.

## Findings
- **`/ready` exists now** (AG-015-21): the smoke script calls it over HTTP through the published backend port.
- **Two demo stores** (AG-015-22). `seed:demo` creates the first store ("AutoCommerce Demo": 7 published products, base prices) and a second one ("AutoCommerce Demo DE", market de, `localhost:8001`) through the same `StoreSetup` code as `POST /admin/ac/stores`: its own sales channel, publishable key, `store_profile` and override price list. The second store sells 5 of the products at base price − 10 % (never above the first store: the first store is the demo channel, not a store profile, and checkout refuses a channel that sells below any store, B185-10). Both are test mode only; publication stays off and `restart_required` stays true, so run the seed before the API server and worker start (as the stack does), because Medusa caches price rule names per process. `SEED_SECOND_STORE=0` seeds only the first store. The storefront container still serves one store (the first key); a second storefront is not part of staging yet.
- **Docker Hub rate limit.** A cold `up` can fail with `429 Too Many Requests` while pulling Caddy or Mailpit. The script retries once after 20 s; re-run if it still fails.
- **Build needs the proxy CA behind an intercepting proxy.** Without `DOCKER_EXTRA_CA`, `npm install -g pnpm` fails with `SELF_SIGNED_CERT_IN_CHAIN` (the Dockerfiles already support the secret).
- Nothing in the existing Dockerfiles, compose file or Caddyfile needed a fix.

## Troubleshooting
| Symptom | Fix |
|---|---|
| "Docker daemon is not running" | Start Docker Desktop, or in a root cloud container `dockerd &` and wait 5 s |
| "port ... already in use" | Stop the local dev stack or another staging stack |
| `SELF_SIGNED_CERT_IN_CHAIN` in a build log | Set `DOCKER_EXTRA_CA` |
| `429 Too Many Requests` on pull | Wait a few minutes and re-run |
| Storefront build fails on fonts | The build needs `fonts.googleapis.com` |
| A check fails | Re-run with `--keep`, then `docker compose -p ac-smoke logs <service>` from the printed temp dir |
