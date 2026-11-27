# Arm compatibility

Status: proposed
Owner: DevOps (AG-002-04)

Evidence that the approved stack builds and runs on 64-bit Arm (`arm64`/`aarch64`), the architecture of the free Oracle Ampere A1 VM planned in the [staging design](staging-deployment-design.md). Tracks risk R-014 and decision D-022 (Arm check on the owner's Apple Silicon Mac via Remote Control).

**Important label:** Apple Silicon is a real Arm CPU, but it is **not** the Oracle Ampere A1 VM. On the Mac, native runs are macOS on `darwin-arm64`, and containers are Linux `arm64` inside Docker's Linux VM. Results here reduce R-014; they do not close it for the Ampere VM. The deployment prompt repeats the checks on the VM itself ([readiness checklist](staging-deployment-design.md#12-deployment-readiness-checklist)).

## 1. Architecture under test
| Run | Host | CPU arch | OS | Containers | State |
|---|---|---|---|---|---|
| A: cloud baseline | Claude cloud session | x86_64 (amd64) | Ubuntu 24.04 | Docker 29.9.3, Compose 5.7.1 | done 2026-11-26 |
| B: Apple Silicon | owner's Mac (Apple M5, 16 GB) via Remote Control | arm64 | macOS 26.6 | Docker 29.9.3, Linux VM `linux/arm64`, 10 CPUs, 7.7 GiB | done 2026-11-26 (containers only, see limitations) |
| C: Oracle Ampere A1 | not created | aarch64 | Ubuntu 24.04 (planned) | native | PROMPT-003, waits on owner approval P3-01; steps in [staging runbook section 12](staging-runbook.md#12-oracle-ampere-run-c-a4-closes-r-014) |

## 2. Versions
| Component | Version | Source |
|---|---|---|
| Node.js | 26.13.1 | `.nvmrc`, image base `node:26.13.1-bookworm-slim` |
| pnpm | 10.28.0 | `package.json` `packageManager` (installed with npm, Node 26 has no Corepack) |
| Medusa | 2.23.0 | `apps/backend/package.json` |
| Next.js | 16.4.6 | `apps/storefront/package.json` |
| PostgreSQL | 17 (`postgres:17-alpine`) in Docker; 16 (apt) in run A | `docker-compose.yml` |
| Redis | 7 (`redis:7-alpine`) in Docker; 7.0.15 (apt) in run A | `docker-compose.yml` |

## 3. Images
| Image | Base | Multi-arch | User | Size (run A, amd64) |
|---|---|---|---|---|
| backend ([Dockerfile](../../apps/backend/Dockerfile)) | `node:26.13.1-bookworm-slim` | yes, built natively for arm64 in run B | `node` (uid 1000) | 1.27 GB amd64, 1.28 GB arm64 |
| storefront ([Dockerfile](../../apps/storefront/Dockerfile)) | `node:26.13.1-bookworm-slim` | yes, built natively for arm64 in run B | `node` (uid 1000) | 0.99 GB amd64 and arm64 |
| `postgres:17-alpine`, `redis:7-alpine` | official | yes (official images publish `linux/arm64/v8`) | image default | run B: both `linux/arm64`, `uname -m` = `aarch64` |

Why Debian slim, not Alpine: the native dependencies (`@swc/core`, `esbuild`, `sharp`, `msgpackr-extract`) ship prebuilt `linux-arm64-gnu` binaries; on musl several would need fallbacks or rebuilds. Image size is acceptable for one VM; trimming (for example dropping the admin build dev dependencies) is later work.

## 4. Commands
Run A (cloud, amd64). Docker Hub returns `429` in the cloud, so the Node base came through Google's mirror and the cloud proxy CA was passed as a build secret:
```
docker build -f apps/backend/Dockerfile \
  --build-arg NODE_IMAGE=mirror.gcr.io/library/node:26.13.1-bookworm-slim \
  --secret id=extra_ca,src=<proxy-ca.crt> -t autocommerce-backend:test .
docker build -f apps/storefront/Dockerfile <same args> -t autocommerce-storefront:test .
docker run --rm --network host --env-file <throwaway env> autocommerce-backend:test npx --no-install medusa db:migrate
docker run -d --network host --env-file <throwaway env> autocommerce-backend:test            # server
docker run -d --network host --env-file <throwaway env> -e MEDUSA_WORKER_MODE=worker \
  -e PORT=9001 -e DISABLE_MEDUSA_ADMIN=true autocommerce-backend:test                         # worker
docker run -d -p 127.0.0.1:8000:8000 autocommerce-storefront:test
curl -s localhost:9000/health; curl -s -o /dev/null -w '%{http_code}' localhost:8000/
docker inspect -f '{{.Name}} {{.State.Health.Status}}' <containers>; docker stats --no-stream
```
Run B (Mac). Node.js is not installed on the owner's Mac and git there has no GitHub login, so the owner downloaded the branch ZIP (`claude/project-thread-7vzmpy` at 1a091b4) and everything ran in Linux arm64 containers; nothing was installed on macOS. Other local containers held ports 5432/6379/8000, so Postgres and Redis ran on a private Docker network and the apps used host ports 19000/18000:
```
docker network create acarm
docker run -d --name acpg --network acarm --platform linux/arm64 -e POSTGRES_USER=autocommerce \
  -e POSTGRES_PASSWORD=local-dev-only -e POSTGRES_DB=autocommerce postgres:17-alpine
docker run -d --name acrd --network acarm --platform linux/arm64 redis:7-alpine
# workspace install and checks on linux/arm64 (in place of native macOS steps)
docker run --rm --platform linux/arm64 -v "$PWD":/src:ro node:26.13.1-bookworm-slim bash -c \
  'cp -a /src /w && cd /w && npm i -g pnpm@10.28.0 && pnpm install --frozen-lockfile && pnpm check'
docker build --platform linux/arm64 -f apps/backend/Dockerfile -t ac-backend:arm64 .
docker build --platform linux/arm64 -f apps/storefront/Dockerfile -t ac-storefront:arm64 .
# DATABASE_URL=postgres://autocommerce:local-dev-only@acpg:5432/autocommerce?sslmode=disable
docker run --rm --network acarm --env-file be.env ac-backend:arm64 npx --no-install medusa db:migrate
docker run -d --name acbe --network acarm --env-file be.env -p 127.0.0.1:19000:9000 ac-backend:arm64
docker run -d --name acwk --network acarm --env-file be.env -e MEDUSA_WORKER_MODE=worker \
  -e DISABLE_MEDUSA_ADMIN=true ac-backend:arm64
docker run -d --name acsf --network acarm -p 127.0.0.1:18000:8000 ac-storefront:arm64
```

## 5. Results
Run A (amd64 baseline, 2026-11-26):
| Check | Result |
|---|---|
| Backend image build | pass (pnpm install, `medusa build`, `pnpm deploy --prod`) |
| Storefront image build | pass (`next build` needs network for `next/font` Google Fonts) |
| `medusa db:migrate` from the image | pass ("Migration scripts completed") against Postgres 16 |
| Backend server container | `Server is ready on port: 9000`, `/health` = `OK`, `/app` (admin) = 200, Docker health `healthy` |
| Worker container | `/health` 200, `/store/regions` 404 (no routes in worker mode), as expected |
| Storefront container | `/` = 200, Docker health `healthy` |
| Idle memory (`docker stats`) | backend 352 MiB, worker 298 MiB, storefront 58 MiB; CPU ~0 % idle |
| Non-root | both images run as uid 1000 |

Run B (Apple Silicon M5, Linux arm64 containers, 2026-11-26):
| Check | Result | Time |
|---|---|---|
| `postgres:17-alpine`, `redis:7-alpine` | both `linux/arm64`, `uname -m` `aarch64`; `pg_isready` accepting connections; Redis `PONG` | ~6 s |
| `pnpm install --frozen-lockfile` (Node v26.13.1 arm64, pnpm 10.28.0) | pass; linux-arm64 prebuilt natives present: sharp + libvips, `@swc/core`, `@next/swc`, rolldown, tailwind oxide, lightningcss, turbo, unrs-resolver, msgpackr-extract; build scripts of msgpackr-extract and protobufjs skipped as expected | 14 s |
| `pnpm check` | exit 0 (format, lint, typecheck, tests, both builds; Turbo "2 successful, 2 total") | 9.5 s |
| Backend image build (`linux/arm64`) | pass, 1.28 GB | 50 s |
| Storefront image build (`linux/arm64`) | pass, 0.99 GB | 30 s |
| `medusa db:migrate` from the image | **fail** without `?sslmode=disable` ("Could not connect to the database ... SSL configuration issue", 10 s timeout); **pass** with it ("Migration scripts completed") | 4 s |
| Seed | not run in this pass (`seed:demo` did not exist yet); see the seed re-run below | |
| Server | `/health` `OK`, `/app` 200, `/store/products` 400 (expected without publishable key) | |
| Worker | healthy | |
| Storefront | `/` 200 | |
| Docker health after 70 s | backend, worker, storefront all `healthy`, 0 restarts; `uname -m` `aarch64`, uid 1000 | |
| Idle memory (`docker stats`) | backend 359 MiB, worker 315 MiB, storefront 49 MiB, Postgres 50 MiB, Redis 11 MiB; all < 1 % CPU | |

Run B2, seed and catalogue re-run on main (owner's Mac, Linux arm64 containers, 2026-11-27 ~00:05 UTC; source: main branch ZIP downloaded 2026-11-27 01:02 Europe/Amsterdam, main at 134ceaf or later). Backend image built from it; `DATABASE_URL` with `?sslmode=disable`; Stripe variables were non-functional placeholders (no Stripe call in this check):
| Check | Result | Time |
|---|---|---|
| `postgres:17-alpine`, `redis:7-alpine` (arm64) | ready, `PONG` | 2 s |
| Backend image build (`linux/arm64`) | pass | 54 s |
| `medusa db:migrate` | pass (153 tables) | 5 s |
| Seed 1 (`npx --no-install medusa exec ./src/scripts/seed-demo.js` in the image) | pass: 1 sales channel, 2 regions, 2 tax regions, 1 API key, 1 stock location, 2 shipping options, 8 products created | 2 s |
| Seed 2 (idempotency) | pass: nothing created, same IDs and key | 1 s |
| `/health` | `OK` | |
| `/store/regions` (publishable key) | `Nederland` (eur, nl), `Deutschland` (eur, de) | |
| `/store/products?region_id=<Nederland>` | 7 published `demo-*` products; the draft `demo-poster` exists in the database but is not returned | |
| Container arch | `aarch64` | |
| Idle memory | backend 253 MiB, Postgres 83 MiB, Redis 11 MiB | |

The same steps on cloud amd64 (2026-11-26 18:10 UTC) gave the same result: seed OK, re-seed without duplicates, 7 products for Nederland.

SSL finding: Medusa 2.23.0 turns on TLS for Postgres unless the URL contains `localhost`, `127.0.0.1` or `sslmode=disable` (`@medusajs/utils/dist/modules-sdk/load-module-database-config.js`). Run A used `127.0.0.1`, so it never showed. Any container-to-container URL (`@postgres:5432`, `@acpg:5432`) to a Postgres without TLS needs `?sslmode=disable`. The staging design sets it (internal Docker network only).

## 6. Limitations
- Run B ran in Linux arm64 containers only. The native macOS steps (`darwin-arm64` `pnpm install`, `medusa start`, `next start` on the host) were not run, because Node.js is not installed on the owner's Mac and installing it was not needed for the goal (the staging VM runs Linux containers too).
- Run A used apt Postgres 16 and Redis 7.0 on the host, not the 17-alpine/7-alpine images (Docker Hub rate limit).
- Seed and catalogue with data were checked in a second pass on main after PR #16 (see below). Native macOS runs were not.
- Run B used the branch ZIP at 1a091b4, not a git clone (no GitHub login on the Mac).
- No load test; memory figures are idle only.
- Apple Silicon (run B) differs from Ampere A1 in CPU model, core count, memory, kernel and host OS; macOS runs Linux containers inside a VM.

## 7. Remaining risks
- R-014 is **reduced, not closed**: the stack installs, checks, builds and runs on Linux arm64 (run B). It stays open until run C on the Ampere VM passes. Run B reduces it to "Ampere-specific" issues (kernel, page size, CPU features), which are unlikely for Node.js and the official images but unproven.
- Native modules without arm64 prebuilds would fail `pnpm install` on Arm; run B checks the current set. New dependencies need the same check.
- 12 GB on the Always Free VM (current Oracle limit, see the staging design) leaves limited headroom for an on-VM image build alongside the running stack.

## Change log
- 2026-11-26 PROMPT-002 AG-002-04: created (T-002-04) with run A; run B pending Remote Control approval.
- 2026-11-26 PROMPT-002 AG-002-04: run B results added (owner's Mac, Linux arm64 containers); `sslmode=disable` finding.
- 2026-11-27 PROMPT-003 AG-003-01: run C plan linked (staging runbook section 12); R-014 still open.
- 2026-11-27 PROMPT-002 AG-002-04: run B2 (seed and catalogue on arm64, main after PR #16) added.
