# Agent brief — AG-002-04 (DevOps engineer: Arm and staging design)

Status: authoritative
Owner: CEO

Prompt: PROMPT-002 · Task: T-002-04 · Model: thread session · Permission level: C1 (I1 on the owner's Mac through Remote Control, read and run only)

## Task
1. Arm verification (R-014, D-022). The owner has an Apple Silicon Mac. Start a Remote Control session on it (the owner approves the prompt) and, in a temporary clone, run: `uname -m`, Node 26.13.1 arm64, pnpm 10.28.0, `pnpm install --frozen-lockfile` (native deps), `pnpm check`, `docker run --platform linux/arm64` for `postgres:17-alpine` and `redis:7-alpine` (`docker image inspect` architecture), Medusa migrate, seed (once T-002-01 lands), `medusa build` + start, `/health`, a catalogue request, Next.js build + start. Also build the backend and storefront Docker images natively for linux/arm64 (Dockerfiles below). Record memory/CPU use while running (`docker stats`). Label clearly: Apple Silicon arm64 is a real Arm CPU, but it is not the Oracle Ampere A1 VM; macOS host + Linux containers.
2. Dockerfiles: `apps/backend/Dockerfile`, `apps/storefront/Dockerfile` (multi-stage, non-root, Node 26 slim/alpine, multi-arch), plus `docker-compose.staging.yml` at repo root as a design artefact (not deployed).
3. `docs/operations/arm-compatibility.md` with: architecture, environment, versions, images, commands, build and runtime results, limitations, remaining risks.
4. `docs/operations/staging-deployment-design.md` for the Oracle Always Free Ampere A1 VM (verify current free limits from Oracle's own docs, cite them): resource budget for Medusa server+worker, Next.js, Postgres, Redis; OS, Docker, reverse proxy (Caddy) and TLS, domain, env and secrets, persistence, backups (R2 per D-014), logs, health checks, restart policy, firewall/SSH hardening, update and rollback, and a "deployment readiness checklist" section for the later deployment prompt. Design only: no VM, no deploy, no public exposure.
5. `docs/operations/troubleshooting.md`: how to diagnose backend/DB/Redis/Stripe unavailable, webhook delivery failure, payment pending, invalid cart, order creation failure, storefront/backend communication failure.

## Allowed changes
`docs/operations/**`, the two Dockerfiles, `.dockerignore`, `docker-compose.staging.yml`, your report. Nothing else; nothing on the owner's Mac outside a temp folder; no installs on the Mac without saying so in the report (prefer what is already there; ask the owner via the CEO thread if Node 26 or Docker is missing).

## Common rules (all PROMPT-002 workstreams)
- Read first: `CLAUDE.md`, [first-shopping-journey.md](../../../architecture/first-shopping-journey.md) (the contract), [market-and-checkout-rules.md](../../../architecture/market-and-checkout-rules.md), [security-baseline.md](../../../security/security-baseline.md), [testing-strategy.md](../../../engineering/testing-strategy.md).
- Start from `origin/claude/project-thread-nashm5` (contracts commit a0238ab or later); work on your own branch; open one PR to `main`; never push to `main`; never merge (the CEO merges under D-019).
- Node 26.13.1 (cloud has Node 22: install from nodejs.org into /opt/node26, verified working), pnpm 10.28.0 via corepack. Docker Hub pulls fail in the cloud (429); use apt `postgresql` 16 and `redis-server` (both preinstalled) for local runs. api.stripe.com is blocked in the cloud by owner choice (D-020): real Stripe runs happen in GitHub Actions only.
- If the contract is wrong or missing something, do not drift: write the proposed change in your report and tell the CEO thread.
- Stay within the allowed paths. No secrets, no live keys, no new technologies beyond the approved stack (adding npm packages from the Medusa/Next/Stripe/Playwright ecosystem that the task needs is allowed; list each one and why). No product scope beyond the contract.
- Run before reporting: `python3 scripts/check_docs.py`, `python3 -m unittest discover -s scripts/tests`, `pnpm check`, plus your own test commands. Paste exact output tails.
- Finish with the 14-item report ([completion-report.md](../../templates/completion-report.md)) committed as `docs/org/reports/PROMPT-002/<agent-id>-report.md` on your branch, and reply in your thread with the PR link.

## Change log
- 2026-11-26 PROMPT-002 CEO: created.
