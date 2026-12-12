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
3. Starts Postgres and Redis, runs `medusa db:migrate`, then the demo seed twice (second run must create nothing and print the same publishable key).
4. Builds the storefront with that key, starts all seven services with `up --wait` (mail profile on) and checks them.
5. Checks: `/health`, Store API regions (Nederland and Deutschland) and products, admin `/app`, storefront `/nl` and `/de`, mail catcher UI, worker log "Server is ready", restart count 0, Caddyfile validates with the pinned Caddy image.

## Evidence (cloud container, 2026-12-12, main 835b0ba, Docker 29.9.3, amd64)
Run with `DOCKER_EXTRA_CA` set: **20 passed, 0 failed, `STAGING SMOKE OK`**. Cold backend build 2 min, storefront build 1 min, migrations 23 s. This is agent-reported evidence from one run; the Docker daemon had to be started by hand (`dockerd &`) in the container. Not covered: Arm, Stripe checkout and webhooks, backups, a real VM.

## Findings
- **No `/ready` endpoint.** The backend only has Medusa's liveness `/health` (also noted in [observability](observability.md)). The script proves readiness through Store API reads, which need Postgres and Redis. A real readiness route is a backend change for a separate task.
- **One store, two regions.** The demo seed creates one sales channel with Nederland and Deutschland regions; the storefront serves `/nl` and `/de`. There are no two separate stores in staging yet.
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
