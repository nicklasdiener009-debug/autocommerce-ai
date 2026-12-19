# Production deployment

Status: draft (B174-01), nothing deployed or bought
Owner: owner decision on hosting; engineering keeps the files current

Files: [docker-compose.production.yml](../../docker-compose.production.yml), [Caddyfile.production](../../Caddyfile.production), templates in [production/](production/). The backend image runs as API (`MEDUSA_WORKER_MODE=server`) or job worker (`worker`) from the same [Dockerfile](../../apps/backend/Dockerfile); the storefront has its own [Dockerfile](../../apps/storefront/Dockerfile). Staging stays on [docker-compose.staging.yml](../../docker-compose.staging.yml).

## What the stack does

- Only Caddy publishes ports (80, 443). Postgres and Redis sit on an internal network with no published port. Caddy gets a free Let's Encrypt certificate per hostname.
- HSTS is `max-age=31536000` only, with no `includeSubDomains`. The admin SPA (`/app`), admin API (`/admin`) and admin login (`/auth/user`) answer 403 unless the client IP is in `ADMIN_ALLOW_CIDRS`. The allowlist sees the direct peer IP, so it works only on a VPS with Caddy's ports published directly, not behind a provider load balancer.
- `preflight` runs `scripts/ops/preflight.py` on `production.env` first. Backend, worker and migration start only if it exits 0, so a BLOCK (weak secret, live Stripe key without approval) stops the stack.
- App containers: non-root, read-only root file system, all capabilities dropped, `no-new-privileges`, restart `unless-stopped`, health checks. Secrets only in env files and Compose secrets, never in images or the compose file.
- Mirrored supplier images live in the `catalogue-images` volume (`IMAGE_MIRROR_DIR`, default `static/mirror`): the worker writes, the API reads.
- Backup: `docker compose --profile backup run --rm backup` writes a verified `pg_dump` to the `backups` volume (14 days). Add the off-site encrypted copy and the restore drill from [backup-restore.md](backup-restore.md).

## Bring-up (owner approves each step; none is done yet)

1. Build: `docker build -f apps/backend/Dockerfile -t autocommerce-backend:production .` and the storefront image with its `NEXT_PUBLIC_*` build args.
2. Copy the templates from `docs/operations/production/`; generate `production.env` with `python3 scripts/ops/gen_secrets.py` (B162-02, merged separately) and fill the owner-only values.
3. `docker compose --profile tools run --rm migrate`, then `docker compose up -d`.
4. Run the go-live check and smoke probe from [go-live-checklist.md](go-live-checklist.md) before any DNS change.

## Hosting options (all prices UNVERIFIED, check the provider page on the day)

| Option | Idea | Monthly cost (UNVERIFIED) | Catch |
|---|---|---|---|
| Own small VPS | one Linux VM with Docker, this compose file as is | roughly EUR 5 to 15 | you patch the OS and watch backups |
| Managed container host | the three app images on a container service, managed Postgres and Redis | roughly EUR 30 to 80 in total | the compose file does not apply as is; Caddy is replaced by the host's TLS |
| Free tier | Oracle Always Free Ampere VM (the staging target) | EUR 0 | limits, account reclaim risk and capacity can change; not for live money without a backup plan |

Any paid choice, and any domain purchase, is an owner decision. Nothing in this repository buys or deploys anything.
