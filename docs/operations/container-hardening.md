# Container and deploy hardening

Status: proposed
Owner: CEO (B131-04, PROMPT-015)

Review of the images ([backend](../../apps/backend/Dockerfile), [storefront](../../apps/storefront/Dockerfile)), the [staging compose file](../../docker-compose.staging.yml), the [dev compose file](../../docker-compose.yml), [Caddyfile.staging](../../Caddyfile.staging) and [.dockerignore](../../.dockerignore). Nothing is deployed; the staging stack is private (loopback + SSH tunnel). Run instructions: [staging-bootstrap.md](staging-bootstrap.md).

## Checklist (state after B131-04)

| Control | State | Where |
|---|---|---|
| Non-root user | backend/storefront `USER node`; Caddy, Mailpit, Stripe CLI uid 65534; Postgres/Redis drop to their own user | Dockerfiles, compose |
| App code read-only for the runtime user | yes: code root-owned; only `/app/static` (backend) and `/app/.next/cache` (storefront) owned by `node` | Dockerfiles |
| Read-only root file system | backend, worker, storefront, Caddy, Mailpit, Stripe CLI; tmpfs for `/tmp`, upload dir, Next cache, npx home | compose `x-readonly-node` |
| Healthchecks | both images (`/health`, storefront `/`), Caddy, Postgres, Redis | Dockerfiles, compose |
| Resource limits | `mem_limit` on every service; `pids_limit` on every service | compose |
| Privileges | `no-new-privileges` everywhere; `cap_drop: ALL` except Postgres/Redis (entrypoints switch user) | compose |
| Clean shutdown | `init: true` on Node services; grace 30 s (Node, Redis), 60 s (Postgres) | compose |
| Pinned base images | Node, Caddy, Postgres, Redis, Mailpit, Stripe CLI by multi-arch digest (dev compose too since B131-04) | Dockerfiles, compose |
| No secrets in images | env only at runtime; build CA via `--secret`; build proxy via predefined proxy args (not kept in history); `.dockerignore` excludes env, keys, `.npmrc`, dumps | Dockerfiles, `.dockerignore` |
| Log rotation | `json-file` 10 MB x 5 on every service; Caddy access logs on tmpfs, 14 days | compose, Caddyfile |
| Network exposure | only Caddy publishes, on 127.0.0.1; data/app/mail networks internal | compose |

## Evidence

`scripts/ops/staging_smoke.sh` section 7 checks the controls above on a real run (non-root, code not writable, no secret-looking values in layers or ENV, HEALTHCHECK present, read-only root fs, log rotation, memory and pids limits, no-new-privileges). Cloud container, Docker 29.9.3, amd64, 2026-12-13: 65 passed, 0 failed (independently reproduced; not production). Behind the session egress proxy run it with `DOCKER_EXTRA_CA=<ca.pem> DOCKER_BUILD_PROXY=http://127.0.0.1:<port>`.

## Open (not fixed here)

- Backend `CMD` runs `npx medusa start`; `init: true` forwards signals, but calling `node` directly would drop npx from the process tree (needs a start-time test of Medusa's CLI entry).
- No CPU limits (2 shared OCPUs; see [staging-deployment-design.md](staging-deployment-design.md) section 2).
- Egress from backend, worker and Stripe CLI is not filtered (accepted for staging, S3-09).
- Uploads in `/app/static` are on tmpfs and lost on restart; a durable file provider is a later decision.
