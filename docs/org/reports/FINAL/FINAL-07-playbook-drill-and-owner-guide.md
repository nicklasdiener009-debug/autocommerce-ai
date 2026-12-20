# Playbook drill-through and owner-guide read-through (P015-09, P015-15)

Status: accepted for test mode, with the limits below
Owner: CEO (FINAL-07)

Evidence class: independently reproduced locally where stated, otherwise "static check" (the step was read against the repository, not executed). Date 2026-12-19, main `dd5df5a`.

## Environment limit (read first)
The staging stack (`docker-compose.staging.yml`, Caddy, restic, Stripe CLI forwarder) needs a Docker daemon. This container has the Docker client only (`docker ps`: cannot connect to the Docker API), so no `C ...` compose command, `pg_dump` against the compose Postgres, `restic` restore or `stripe-cli` step could be run. Local Postgres 16 and Redis were available and were used for everything that can run without Docker. Those steps stay "not tested" and belong to the real staging rehearsal (FINAL-09).

## rollback-playbooks.md
| Playbook | Step | Result |
|---|---|---|
| 1 Failed deploy | Migration check command (`git diff --stat <old>..<new> -- apps/backend/src/**/migrations`) | static check: path pattern valid |
| 1 | `C ... up -d --wait`, `ps`, smoke curl, test checkout | not tested (no Docker) |
| 2 Bad migration | `python3 scripts/ops/migration_check.py --db --base-ref <sha>` | run: static ok (56 migration files), fresh ok (56 migrations, 100 custom tables), snapshots and down/up checked, RESULT OK |
| 2 | stop, `pg_dump`, `dropdb`, `createdb`, restic restore | not tested (no Docker or restic); the sandbox restore drill is recorded in the AG-015-03a report |
| 3 Stripe webhook outage | Routes and idempotency table named in the text (`processed_stripe_event`, `POST /admin/ac/finance/reconciliations`) | static check: model and route exist; HTTP suites `stripe-webhook-alias`, `governance`, `supplier-orders-governance`: 3 suites, 33 tests passed |
| 3 | stripe-cli logs, `stripe events resend` | not tested (needs Stripe account and Docker) |
| 4 Supplier feed outage | `suppliers/[id]/runs`, `[id]/status`, `[id]/sync`, `governance/pauses`, `governance/pauses/lift`, `supplier-orders` routes | static check: all route directories exist under `apps/backend/src/api/admin/ac/`; pause and lift covered by `governance.spec.ts` (passed) |
| 4 | Admin token via `/auth/user/emailpass` | not tested live |

Findings: no wrong command, route or path found; no playbook text changed. Links in `rollback-playbooks.md`, `incident-response.md` and `owner-launch-todo.md` resolve (one apparent miss in incident-response is the URL-encoded `%5Bcart_id%5D` path, which is correct). `python3 scripts/check_docs.py` passes.

## owner-guide.md read-through
Read in full against the repository. Fixed: stale "only wave 2a is on main" status line (now lists the pages that exist under `apps/backend/src/admin/routes/control-centre/`); the incident reference "once the wave 2 branch is merged" now links incident-response.md and rollback-playbooks.md; the support line no longer cites blind set 10 and now links the evaluation report. Links: all resolve. One-click steps: the owner-only steps live in [owner-launch-todo.md](../../../operations/owner-launch-todo.md) as checkboxes; the guide itself asks for no command line work.
Leftovers: the guide still says "accountant" in the exception table and the monthly routine; the owner has no accountant at present, so the owner reads those as "self-review with the Finance CSV". Not reworded here to avoid changing the exception contract.

## Verdict
Test-mode accepted for P015-09 (incident response and rollback playbooks: statically verified plus local migration check) and P015-15 (owner guide). Live drill on the staging stack: not done, required before any production claim.
