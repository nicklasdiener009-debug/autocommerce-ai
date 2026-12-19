# FINAL-09 rehearsal run list (prepared, run-only)

Status: DRAFT, prepared 2026-12-19 for FINAL-09 (rows P015-10, P015-13, P015-16). Nothing below has been run yet.
Owner: lead (part 8); the FINAL-09 worker runs it.

Goal: FINAL-09 only runs these steps in order and records evidence; no exploring. Test keys only, local stack, no real supplier, no live Stripe, no customer message. Tooling and its limits: [launch-rehearsal.md](launch-rehearsal.md) section "Rehearsal tooling". Payload shapes: the named integration spec is the reference for each call (copy its body, do not invent fields).

## Preconditions (check first, stop with FAIL if one is missing)
1. Machine with Docker, root (nsenter), node 26 and `pnpm install` (the cloud worker container has no Docker: use a container that has it, or the owner's Mac runner).
2. `main` contains: PR203 (step-up sweep) plus the step 0 fix, the go-live check (branch `task/B162-06-go-live`, IR-W2-197 ACCEPT at f754c260, no PR yet), and the money/return/supplier PRs listed under "Missing inputs" in the FINAL-09 prep report.
3. Evidence folder: `/tmp/final09/` (logs), screenshots only in a short separate session.

## Step 0 (security Lows from IR-W2-271)
- Failing-first tests: `apps/backend/integration-tests/http/admin-identity-lows.spec.ts` (branch `task/FINAL-09-step0-tests`, from the PR203 head). Both fail on 803de437 for the right reason: L1 `GET /admin/invites` returns the pending token; L2 no SELF_CONFIRM rows after a successful invite or key step-up.
- Fix: strip `token` from core `GET /admin/invites` and `GET /admin/invites/:id` (also with `fields`), and call `recordSelfConfirm` after the invite create, invite resend and API key create succeed (subject = the created invite or key id). Then an opus diff-only review in another session.
- Gate: `cd apps/backend && TEST_TYPE=integration:http NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand --forceExit integration-tests/http/admin-identity-lows.spec.ts integration-tests/http/admin-auth.spec.ts`.

## Rehearsal steps, in order
| # | Step | Command or call | Reference spec | Evidence to keep |
|---|---|---|---|---|
| 1 | Boot with Stripe fixture and synthetic supplier | `DOCKER_EXTRA_CA=/root/.ccr/ca-bundle.crt scripts/ops/staging_smoke.sh --fixture-stripe --synthetic-supplier` | scripts/tests/test_smoke.py | `STAGING SMOKE OK`, SMOKE_DIR path |
| 2 | Two admins (approvals need a second one, F-11) | `POST /admin/ac/invites {email, password}` as admin 1 (step-up), accept, sign in as admin 2 | admin-auth.spec.ts | invite id, two user ids (no tokens in the log) |
| 3 | Order | storefront checkout NL store, then `scripts/ops/rehearsal_fixture.sh pay <SMOKE_DIR>` | stripe-fixture-money.spec.ts | order id, paid status, order mail in Mailpit |
| 4 | Supplier order and tracking | routing on the synthetic offer, `POST /admin/ac/supplier-orders/:id/submit`, shipments | supplier-orders.spec.ts | supplier order id, state trail |
| 5 | Supplier cancel | second order, `POST /admin/ac/supplier-orders/:id/cancel`, then `POST /admin/ac/order-ops/:order_id/cancel-decision` | supplier-orders.spec.ts, order-ops.spec.ts | cancel state, customer refund created |
| 6 | Return | `POST /store/ac/self-service/return-request`, then `POST /admin/ac/post-purchase/returns/:id/decide` and `/transition` | return-lifecycle.spec.ts | return id and state trail |
| 7 | Refund (two-admin approval) | `POST /admin/ac/post-purchase/refunds`, approve as the other admin via `/refunds/:id/:action` | post-purchase.spec.ts, stripe-fixture-money.spec.ts | refund id, fixture refund, ledger entry, credit note |
| 8 | Privacy request | `POST /store/ac/self-service/privacy-request`, then admin `/verify`, `/start`, `/export`, `/complete` | privacy-e2e.spec.ts, self-service.spec.ts | request id, export file (no personal data copied into the report) |
| 9 | Alert drill | stop the worker container 15 min or feed a failing log: `python3 -I scripts/ops/launch_probe.py --health fail --job supplier-sync=999 < backend.log`; check `GET /admin/ac/alerts` | alerts.spec.ts, scripts/tests/test_launch_probe.py | probe exit code, alert row |
| 10 | Pause switch | `POST /admin/ac/governance/pauses` (store scope), try a guarded write (refused), `POST /admin/ac/governance/pauses/lift` | store-launch.spec.ts, simulation/phase-b.spec.ts | refusal code, pause event rows |
| 11 | Go-live check | `python3 -I scripts/ops/go_live_check.py --env-file <SMOKE_DIR>/staging.env --backend-url http://127.0.0.1:9000 --drill-report /tmp/drill.json --json /tmp/final09/go-live.json` | scripts/tests/test_go_live_check.py (on the go-live branch) | GO/NO-GO table; expected NO-GO rows only for owner items |
| 12 | Stop | `scripts/ops/rehearsal_fixture.sh stop <SMOKE_DIR>`, then `docker compose down` per staging_smoke.sh | | |

## After the run
- Update [go-no-go.md](go-no-go.md) to the test-mode verdict (GO in test mode) with the owner-only items as one-click steps: supplier credentials, OSS registration, hosting choice, Stripe live yes, seller identity. Then [activation-checklist.md](activation-checklist.md) and [go-live-checklist.md](go-live-checklist.md).
- Ledger: one `ROW` event per row (P015-10, P015-13, P015-16) with `v=VERIFIED` or `v=FAIL` (progress_regen.py ignores other verdicts such as PASS).
- Re-check flake X-06 once (not reproduced in 2 runs).
