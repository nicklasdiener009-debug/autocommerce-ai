# Arm compatibility

Status: proposed
Owner: DevOps (AG-002-04)

Evidence that the approved stack builds and runs on 64-bit Arm (`arm64`/`aarch64`), the architecture of the free Oracle Ampere A1 VM planned in the [staging design](staging-deployment-design.md). Tracks risk R-014 and decision D-022 (Arm check on the owner's Apple Silicon Mac via Remote Control).

**Important label:** Apple Silicon is a real Arm CPU, but it is **not** the Oracle Ampere A1 VM. On the Mac, native runs are macOS on `darwin-arm64`, and containers are Linux `arm64` inside Docker's Linux VM. Results here reduce R-014; they do not close it for the Ampere VM. The deployment prompt repeats the checks on the VM itself ([readiness checklist](staging-deployment-design.md#12-deployment-readiness-checklist)).

## 1. Architecture under test
| Run | Host | CPU arch | OS | Containers | State |
|---|---|---|---|---|---|
| A: cloud baseline | Claude cloud session | x86_64 (amd64) | Ubuntu 24.04 | Docker 29.9.3, Compose 5.7.1 | done 2026-11-26 |
| B: Apple Silicon | owner's Mac via Remote Control | arm64 | macOS | Docker Linux VM, `linux/arm64` | **PENDING**: waiting for the owner to approve the Remote Control session |
| C: Oracle Ampere A1 | not created | aarch64 | Ubuntu 24.04 (planned) | native | future deployment prompt |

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
| backend ([Dockerfile](../../apps/backend/Dockerfile)) | `node:26.13.1-bookworm-slim` | yes (official base is multi-arch; no arch-specific steps) | `node` (uid 1000) | 1.27 GB |
| storefront ([Dockerfile](../../apps/storefront/Dockerfile)) | `node:26.13.1-bookworm-slim` | yes | `node` (uid 1000) | 0.99 GB |
| `postgres:17-alpine`, `redis:7-alpine` | official | yes (official images publish `linux/arm64/v8`) | image default | pulled in run B |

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
Run B (Mac) uses the same commands with `--platform linux/arm64` and no mirror or CA arguments, plus the native steps: `uname -m`, `node -p process.arch`, `pnpm install --frozen-lockfile`, `pnpm check`, `db:migrate`, seed (once T-002-01 lands), `medusa build` + start from `.medusa/server`, `/health`, a catalogue request, Next.js build + start.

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

Run B (Apple Silicon): **PENDING**. Filled in from the Remote Control session's output when the owner approves it.

## 6. Limitations
- No Arm result yet (run B pending). Run A proves the Dockerfiles, not Arm.
- Run A used apt Postgres 16 and Redis 7.0 on the host, not the 17-alpine/7-alpine images (Docker Hub rate limit).
- No seed or catalogue request yet: the demo seed is T-002-01's work and had not landed when this was written.
- No load test; memory figures are idle only.
- Apple Silicon (run B) differs from Ampere A1 in CPU model, core count, memory, kernel and host OS; macOS runs Linux containers inside a VM.

## 7. Remaining risks
- R-014 stays open until run C on the Ampere VM passes. Run B reduces it to "Ampere-specific" issues (kernel, page size, CPU features), which are unlikely for Node.js and the official images but unproven.
- Native modules without arm64 prebuilds would fail `pnpm install` on Arm; run B checks the current set. New dependencies need the same check.
- 12 GB on the Always Free VM (current Oracle limit, see the staging design) leaves limited headroom for an on-VM image build alongside the running stack.

## Change log
- 2026-11-26 PROMPT-002 AG-002-04: created (T-002-04) with run A; run B pending Remote Control approval.
