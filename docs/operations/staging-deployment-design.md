# Staging deployment design (Oracle Always Free Ampere A1)

Status: proposed
Owner: DevOps (AG-002-04)

> **PROMPT-003 update (2026-11-27):** staging is planned as **private** (no public ports, SSH tunnel, Stripe CLI forwarder; owner decision P3-02 pending). The operational source of truth is now the [staging runbook](staging-runbook.md); the compose file implements the private model. Sections 2, 5 and 10 below describe the later **public** mode (domain, TLS, ports 80/443), which needs its own owner decision.

Design for the first staging environment: one Oracle Cloud Infrastructure (OCI) Always Free Ampere A1 VM running the approved stack ([ADR-0001](../architecture/adr/ADR-0001-technology-stack.md), [ADR-0002](../architecture/adr/ADR-0002-architecture-style.md)) in Docker Compose. **Design only.** No VM exists, nothing is deployed, nothing is publicly exposed. The deployment itself is a later prompt and needs owner approval. The compose file [`docker-compose.staging.yml`](../../docker-compose.staging.yml) and the images built by [`apps/backend/Dockerfile`](../../apps/backend/Dockerfile) and [`apps/storefront/Dockerfile`](../../apps/storefront/Dockerfile) are the matching artefacts. Arm evidence: [arm-compatibility.md](arm-compatibility.md). Diagnosis: [troubleshooting.md](troubleshooting.md).

## 1. Free limits (verified from Oracle's own docs)
Source: [OCI Always Free Resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm), page last modified 2026-06-12, read 2026-11-26.

| Resource | Always Free limit (quoted or summarised from the page) |
|---|---|
| Ampere A1 Compute (`VM.Standard.A1.Flex`) | "the first 1,500 OCPU hours and 9,000 GB hours per month for free", i.e. **2 OCPUs and 12 GB memory** in total, allocated flexibly (one VM with both, or two 1-OCPU VMs) |
| Region | Always Free compute and block volumes must be created in the tenancy's **home region**; elsewhere they are billed |
| Block Volume | 200 GB total (boot + block volumes) and five volume backups; boot volume default 50 GB |
| Outbound data | 10 TB per month |
| Networking | up to 2 VCNs; Flexible Load Balancer (10 Mbps) and Network Load Balancer, one each |
| Idle reclamation | "Idle Always Free compute instances may be reclaimed by Oracle": over 7 days, 95th-percentile CPU < 20 %, network < 20 % and (A1 only) memory < 20 % |
| Capacity | "out of host capacity" errors are a temporary shortage of A1 shapes in the home region |

Note: older guides quote 4 OCPUs / 24 GB for A1. The current page says 2 OCPUs / 12 GB; this design budgets for that. Re-check the tenancy's own figures under Governance and Administration > Limits, Quotas and Usage before the deployment prompt.

## 2. Topology
```
Internet ──443/80──▶ Caddy (TLS, reverse proxy)
                      ├── shop.<domain>        ─▶ storefront:8000 (Next.js)
                      └── api.<domain>          ─▶ backend:9000   (Medusa, MEDUSA_WORKER_MODE=server)
                                                   worker         (Medusa, MEDUSA_WORKER_MODE=worker, no public route)
                      internal Docker network:     postgres:5432, redis:6379 (no published ports)
```
- One VM, `VM.Standard.A1.Flex`, 2 OCPUs, 12 GB, Ubuntu 24.04 LTS (aarch64) or Oracle Linux 9 (aarch64). Recommendation: **Ubuntu 24.04 LTS**, because the CI and cloud sessions already use Ubuntu and the Docker apt repository supports arm64.
- Docker Engine and the Compose v2 plugin from Docker's official apt repository (free, Apache-2.0). No Kubernetes.
- Medusa runs as two processes from one image, as ADR-0002 requires: `server` (HTTP API, admin) and `worker` (subscribers, scheduled jobs, workflow steps). Checked on 2026-11-26: worker mode still answers `/health` and serves no store routes.
- Medusa admin at `api.<domain>/app`. On staging it is restricted by Caddy to an IP allow-list or basic auth until the admin is needed (GUESS: allow-list of the owner's IP is simplest; decide in the deployment prompt).

## 3. Resource budget (12 GB, 2 OCPUs)
| Service | `mem_limit` | Measured idle RSS (amd64, 2026-11-26) | Notes |
|---|---|---|---|
| backend (server) | 2 GB | 352 MiB (arm64: 359 MiB) | grows with traffic and admin use |
| worker | 1.5 GB | 298 MiB (arm64: 315 MiB) | workflow and event processing |
| storefront | 1 GB | 58 MiB (arm64: 49 MiB) | Next.js `next start`; rendering spikes |
| postgres | 2 GB (`shm_size` 256 MB) | not measured (apt Postgres used) | arm64 idle 50 MiB; `shared_buffers` 512 MB, `max_connections` 50 |
| redis | 512 MB (`maxmemory` 384 MB, `noeviction`, AOF on) | arm64 idle 11 MiB | eviction would silently drop workflow data |
| caddy | 128 MB | not measured | |
| **Total limits** | **7.1 GB** | | leaves ~4.9 GB for the OS, Docker, page cache and an on-VM image build |

Idle figures come from the amd64 cloud run and the arm64 run on the owner's Mac ([arm-compatibility.md](arm-compatibility.md)). CPU is shared; no CPU limits are set at first, because 2 OCPUs leave no room to split. A 4 GB swap file is added as a safety net against OOM during image builds.

Disk: one 100 GB boot volume (OS, Docker images, volumes) within the 200 GB free total, leaving room for a second volume later. Postgres data on a named volume; if it outgrows the boot volume, move it to a separate free block volume.

Idle reclamation risk: a quiet staging VM can fall below all three 20 % thresholds and be reclaimed. Mitigations: (a) keep backups off the VM (section 7) so a reclaimed VM is rebuilt from scratch in under an hour with the checklist, (b) the owner may upgrade the tenancy to Pay As You Go, which Oracle community sources say exempts it from idle reclamation while keeping Always Free resources free (GUESS, not on the Oracle page above; it also needs a card on file, so it is an owner decision, not a default). Do not run synthetic load to dodge the rule.

## 4. Images and releases
- Built natively on the VM (`docker build` on aarch64) from a tagged git checkout, tagged `autocommerce-backend:<git-sha>` and `autocommerce-storefront:<git-sha>`; compose reads `BACKEND_IMAGE`/`STOREFRONT_IMAGE`. No paid registry. Alternative for later: build multi-arch in GitHub Actions with `docker buildx` and push to GHCR (free for public images; private image storage counts against the Free plan's package quota: GUESS, check before use).
- `NEXT_PUBLIC_MEDUSA_BACKEND_URL` is a build arg of the storefront image (inlined at build time): `https://api.<domain>`.
- Images are non-root (`node`, uid 1000), multi-stage, `node:26.13.1-bookworm-slim` base (glibc, so native modules such as `@swc/core`, `esbuild`, `sharp` and `msgpackr` use their prebuilt linux-arm64 binaries; Alpine/musl would need more native rebuilds).
- Base and service images are pinned by multi-arch index digest (security review D-02): `node:26.13.1-bookworm-slim` in both Dockerfiles, `caddy:2-alpine`, `postgres:17-alpine`, `redis:7-alpine` in the compose file (digests read 2026-11-26). Postgres 17 on staging vs Postgres 16 in CI is a known gap: align CI to 17 or accept it in the deployment prompt. Updates should come through Dependabot's `docker` ecosystem (a config change outside this brief).

## 5. Reverse proxy, TLS and domain
- Caddy 2 (Apache-2.0) terminates TLS with automatic Let's Encrypt certificates (HTTP-01 on port 80). Free.
- Domain: needs an owner-provided domain or subdomain; buying one costs money and needs owner approval. Free fallback for an internal staging check: none that gives stable public TLS without a domain, so the deployment prompt starts by asking the owner.
- Caddyfile sketch (lives next to the compose file on the VM, not committed until the deployment prompt):
  ```
  shop.<domain> {
    encode zstd gzip
    reverse_proxy storefront:8000
  }
  api.<domain> {
    encode zstd gzip
    @admin path /app /app/*
    # handle @admin { basic_auth { ... } }   # or remote_ip allow-list
    reverse_proxy backend:9000
  }
  ```
- Security headers (HSTS, `X-Content-Type-Options`, `Referrer-Policy`, frame-ancestors) set in Caddy; values in the deployment prompt.
- Stripe webhooks reach `https://api.<domain>/hooks/payment/stripe-checkout_stripe-checkout`; Caddy must pass the body unchanged (it does by default).

## 6. Environment and secrets
- Least privilege, one env file per consumer, each owned by the deploy user, `chmod 600`, never committed, never in an image; copies only in the owner's password manager:
  - `staging.env`: backend and worker only (all backend secrets below).
  - `storefront.env`: storefront only, and nothing else: `NEXT_PUBLIC_MEDUSA_BACKEND_URL` (internal `http://backend:9000`; the storefront reads it in server code only), `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` (public value), `NEXT_TELEMETRY_DISABLED=1`. Because Next.js inlines `NEXT_PUBLIC_*` at build time, the same two values are also passed as storefront image build args. The storefront never receives the database URL, JWT/cookie secrets or Stripe secrets, so a storefront compromise does not hand over the backend (security review D-01).
  - `secrets/postgres_password` and `secrets/redis_password`: mounted as Compose secrets into Postgres and Redis only.
- `DATABASE_URL` points at the compose service and must end in `?sslmode=disable` (`postgres://autocommerce:<password>@postgres:5432/autocommerce?sslmode=disable`): Medusa 2.23.0 enables TLS for any host other than localhost, and this Postgres is reachable only on the internal Docker network, without TLS (found in the Arm run, [arm-compatibility](arm-compatibility.md#5-results)).
- `REDIS_URL` carries the Redis password: `redis://:<redis_password>@redis:6379`. Redis reads `requirepass` from a private config file generated from its secret at start (mode 600, never on the command line, so not visible in `ps`) and still runs through the official entrypoint, which drops to the `redis` user (security review D-04). Without the password, no other container on the network can read or flush it (security review D-03).
- `staging.env` variable names (values never written down anywhere else): `DATABASE_URL`, `REDIS_URL`, `STORE_CORS`, `ADMIN_CORS`, `AUTH_CORS`, `JWT_SECRET`, `COOKIE_SECRET`, `AUTH_MFA_ENCRYPTION_KEY`, `STRIPE_TEST_SECRET_KEY` (must start `sk_test_`; live keys refused by the backend), `STRIPE_WEBHOOK_SECRET`, `STOREFRONT_URL`, `MEDUSA_DISABLE_TELEMETRY=true`, plus the backup credentials in a separate `backup.env` used only by the backup job (names in [`staging/backup.env.example`](staging/backup.env.example); provider Backblaze B2 since P3-04).
- Secrets generated on the VM (`openssl rand -hex 32`), rotated on suspicion and at least yearly ([security baseline](../security/security-baseline.md#secrets-management)).
- Staging uses Stripe TEST mode only (contract principle 4). A separate webhook endpoint secret is created in the Stripe dashboard for the staging URL.

## 7. Persistence and backups (D-014; provider Backblaze B2 since P3-04)
- Named volumes: `postgres-data`, `redis-data` (AOF). In the private mode Caddy keeps no state (tmpfs); a public mode adds `caddy-data` (certificates) and `caddy-config`.
- Implemented in PROMPT-003 with restic to Backblaze B2 (owner decision P3-04, 2026-11-27, instead of the R2 planned here; runbook section 9). Original plan: daily logical backup at 03:00 Europe/Amsterdam: `pg_dump -Fc` from the postgres container, compressed, encrypted before upload, uploaded to a private Cloudflare R2 bucket (S3-compatible) with a lifecycle rule: keep 14 daily and 8 weekly. Tool choice for encryption and upload (for example `rclone` with its crypt backend, or the AWS CLI with `gpg`) is a new tool and needs a CEO decision in the deployment prompt; all candidates are free and open source. R2 free tier size (GUESS: 10 GB-month storage, no egress fees) to be verified from Cloudflare's docs then.
- Redis is not backed up off-site: it holds events, workflow state and locks, which are rebuildable; carts and orders live in Postgres.
- Restore drill before go-live and monthly: restore the latest dump into a throwaway Postgres container, run `medusa db:migrate` against it and count products and orders. A backup that has never been restored counts as missing.
- OCI boot volume backups (five free) as a second layer before risky changes (OS upgrades).

## 8. Logs and health checks
- Docker `json-file` driver with rotation (`max-size` 10 MB, `max-file` 5) on every service, so logs cannot fill the disk.
- Application logs carry IDs only (contract section 6); no payloads, emails, addresses or secrets. `journalctl` for the host.
- Health checks: backend and worker `GET /health` (image `HEALTHCHECK`), storefront `GET /` < 500, `pg_isready`, authenticated `redis-cli ping`. Compose `depends_on: condition: service_healthy` orders start-up.
- External uptime check (free tier of an uptime service, or a GitHub Actions cron hitting `/health`: decide in the deployment prompt) alerts the owner by email.

## 9. Restart policy
- `restart: unless-stopped` on every service; Docker starts on boot (`systemctl enable docker`), so the stack comes back after a VM reboot.
- `mem_limit` on every service, so one runaway container is OOM-killed and restarted instead of taking down the VM.
- Migrations are a separate one-off command before starting a new backend version, never on container start (two replicas of start-time migrations race).

## 10. Firewall and SSH hardening
- OCI security list / network security group: inbound TCP 22 from the owner's IP only (or OCI Bastion, free), TCP 80 and 443 from anywhere, UDP 443 for HTTP/3. Nothing else. Postgres and Redis publish no ports at all.
- Host firewall: `ufw` default deny inbound, allow 22/80/443. Note that Docker-published ports bypass `ufw`; only Caddy publishes ports, which is why this matters.
- SSH: key-only (`PasswordAuthentication no`), `PermitRootLogin no`, a dedicated `deploy` user in the `docker` group (docker group is root-equivalent; accepted on a single-purpose VM), `fail2ban` or OCI's default rate limiting (decide in the deployment prompt).
- `unattended-upgrades` for security updates; reboot window weekly.
- No public Medusa admin without the restriction in section 2.

## 11. Update and rollback
Update:
1. `git fetch && git checkout <tag>` in the deploy checkout.
2. Build both images tagged with the new SHA (old images stay).
3. Take an on-demand `pg_dump` (section 7).
4. Run migrations with the new image: `docker compose run --rm backend npx --no-install medusa db:migrate`.
5. `BACKEND_IMAGE=...:<sha> STOREFRONT_IMAGE=...:<sha> docker compose -f docker-compose.staging.yml up -d`.
6. Smoke test: `/health`, storefront home, a catalogue request, one Stripe test checkout.

Rollback:
- Code only (no migration in the release): `up -d` with the previous SHA tags. Minutes.
- With migrations: Medusa migrations are forward-only; restore the pre-update dump into Postgres, then start the previous tags. Every release notes whether it contains migrations.
- Keep the last three image tags; prune older ones with `docker image prune`.

## 12. Deployment readiness checklist
For the later deployment prompt. Every item needs evidence (command output or link) before go-live.
- [ ] Owner approval for the deployment prompt, the domain and any cost (expected cost: 0)
- [ ] OCI tenancy home region chosen; A1 capacity available; tenancy limits page shows 2 OCPU / 12 GB free
- [ ] Arm run on real Ampere hardware (this VM) repeats [arm-compatibility.md](arm-compatibility.md) steps: build, migrate, seed, health, catalogue, storefront
- [ ] Domain or subdomain and DNS records `shop.` and `api.` pointing to the VM's public IP
- [ ] VM hardened (section 10): SSH key only, `ufw`, security list, unattended upgrades
- [ ] Docker Engine and Compose v2 installed from Docker's apt repository; versions recorded
- [ ] Image digests (pinned 2026-11-26) still current or deliberately updated
- [ ] `staging.env`, `storefront.env`, `secrets/postgres_password`, `secrets/redis_password` created on the VM with `chmod 600`; variable names checked against section 6; `storefront.env` holds only its four variables (runbook 4.2); no live Stripe key
- [ ] Stripe TEST webhook endpoint for the staging URL created by the owner; `STRIPE_WEBHOOK_SECRET` set
- [ ] Caddyfile with admin restriction and security headers; certificates issued
- [ ] Migrations and demo seed run; publishable key recorded (public value)
- [ ] Health checks healthy for all six services; `docker stats` within the section 3 budget
- [ ] Backup job installed; first B2 upload verified; restore drill passed
- [ ] Uptime check alerting the owner
- [ ] Rollback rehearsed once (previous tags)
- [ ] Stripe test checkout end to end on staging: paid, cancelled, declined card never paid
- [ ] [troubleshooting.md](troubleshooting.md) reviewed against staging paths
- [ ] Idle reclamation accepted or mitigated (section 3), owner informed

## Change log
- 2026-11-26 PROMPT-002 AG-002-04: created (T-002-04). Design only, nothing deployed.
- 2026-11-26 PROMPT-002 AG-002-04: arm64 idle memory and the `sslmode=disable` requirement added.
- 2026-11-26 PROMPT-002 AG-002-04: security review D-01 (separate `storefront.env`), D-02 (digest pins), D-03 (Redis password) applied.
- 2026-11-27 PROMPT-003 AG-003-01: private access model; operations moved to [staging-runbook.md](staging-runbook.md); compose hardened (internal networks, loopback-only Caddy, non-root Caddy/forwarder/mail catcher, `no-new-privileges`, `cap_drop`, Stripe CLI forwarder, Mailpit, restic backups).
- 2026-11-26 PROMPT-002 AG-002-04: security re-review D-04 (Redis ran as root, password visible in ps) fixed: password via private config file, official entrypoint drops to the redis user.
