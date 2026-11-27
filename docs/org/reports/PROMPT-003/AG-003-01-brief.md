# Agent brief — AG-003-01 (DevOps: private Oracle staging)

Status: authoritative
Owner: CEO

Prompt: PROMPT-003 · Workstream A · Model: strong model for design and security of exposure; standard for runbooks · Permission level: C1 in a thread; any infrastructure action only after owner approval recorded by the CEO

## Objective
Turn the staging design (`docs/operations/staging-deployment-design.md`, `docker-compose.staging.yml`, Dockerfiles) into a reproducible, private, recoverable staging deployment on a real OCI Always Free Ampere A1 VM, and close R-014 with real A1 evidence. Checklist rows P1-02, A1-01..A5-03.

## Task
1. **Prerequisite audit** (A1): list exactly what exists and what is missing: OCI tenancy and region, A1 capacity, OS image and arch, OCPU/RAM, boot volume, VCN/subnet, security list, SSH, domain, TLS, R2 bucket and keys, secrets list, Docker/Compose versions. Nothing is assumed; everything we cannot see is an owner question. Send the list of owner questions to the CEO thread at once.
2. **Access model** (A2, P1-02): recommend a private arrangement. Compare (a) no public ports, access via SSH tunnel only; (b) Tailscale or similar free mesh VPN; (c) Cloudflare Tunnel + Cloudflare Access (free plan, ties in with R2); (d) public Caddy with basic auth/IP allow-list. Stripe TEST webhooks need a reachable URL: show how each option handles it (e.g. a single path-restricted public route for `/hooks/stripe` only, or Stripe CLI forwarding). Recommend one; the CEO takes it to the owner.
3. **Compose hardening without the VM** (A3): pinned digests, non-root app containers, Redis `requirepass`, no published DB/Redis ports, internal networks, secrets files, health checks, restart policies, mem limits, dependency conditions, JSON logs, Caddy config for the chosen access model, admin never reachable unauthenticated. Validate with `docker compose config` and, where Docker works in your sandbox, an amd64 smoke run.
4. **Runbooks** (A5): `docs/operations/staging-runbook.md`: deploy, env vars (names only), migrations, update, backup (tool recommendation, e.g. restic or pg_dump + rclone to R2, owner approves), restore (to be drilled), rollback, troubleshooting.
5. **Real A1 run** (A4) only after the CEO confirms owner approval and access: builds, install, migrations, Redis, backend/worker/storefront, health, seed idempotency, catalogue, guest journey, Stripe TEST config; record `uname -m`, memory, timings in `docs/operations/arm-compatibility.md`. Access to the VM will most likely be through the owner (Remote Control on their Mac with SSH to the VM, or the owner running commands); design the steps for that.
6. Do not call staging production-ready.

## Allowed changes
`docker-compose.staging.yml`, `deploy/` is NOT approved as a new top-level dir: keep staging files beside the compose file or under `docs/operations/`, Dockerfiles in `apps/*/Dockerfile`, `docs/operations/**`, `.github/workflows/` only for a staging image build job if needed (CEO review). Not: application code.

## Common rules (all PROMPT-003 agents)
- Read first: `CLAUDE.md`, `docs/org/07-token-efficiency-policy.md` (D-023), `docs/architecture/first-shopping-journey.md` (contract v2), `docs/org/reports/PROMPT-002/FINAL-REPORT.md` sections M and O, `docs/org/reports/PROMPT-002/AG-002-06-code-review.md`.
- Base: latest `main` (1780aae at brief time). One branch `claude/p3-<workstream>-*` (your thread branch is fine), one PR per coherent slice, PR template filled with real command output. Never push to `main`, never merge; the CEO merges under D-019.
- Stack is fixed (Medusa 2.23.0, Next 16.4.6, Node 26.13.1, pnpm 10.28.0, Postgres 17, Redis 7). Any new dependency or service needs a CEO note in the PR and, if it is a new technology, an owner decision via the CEO.
- Preserve: webhook signature verification, atomic event claiming, duplicate-order prevention, backend-authoritative prices, opaque order_ref guest access, store blocks on direct cart/order completion, live-key rejection, security headers, CI and E2E.
- Free options only. No live Stripe, no production, no real customer data, no external accounts without owner approval (ask the CEO; the CEO routes it to the approvals thread).
- Gotchas: the cloud sandbox blocks api.stripe.com (real Stripe only runs in the GitHub Actions E2E job); local integration tests use DB_HOST=127.0.0.1 DB_USERNAME=autocommerce DB_PASSWORD=local-dev-only REDIS_URL=redis://127.0.0.1:6379; Docker Hub may 429, use apt postgres/redis; Node 26 from nodejs.org.
- Tests before reporting: `python3 scripts/check_docs.py`, `python3 -m unittest discover -s scripts/tests -v`, `pnpm check`, plus your backend unit/integration tests. Check the CI run on your PR head; never claim green without it.
- Report to the CEO thread in `docs/org/reports/PROMPT-003/<AGENT-ID>-report.md` using `docs/org/templates/completion-report.md`, and include: scope, files changed, branch/PR, tests executed, actual results, outstanding issues, evidence, revisions requested, final status. Token figures only if the platform shows them, else "n/a (not reported)".
