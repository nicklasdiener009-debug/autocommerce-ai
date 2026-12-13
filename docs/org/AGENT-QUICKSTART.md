# Agent quickstart

Status: active (B146-05, 2026-12-13)
Owner: CEO

The one page a worker reads before its brief. Rules: [CLAUDE.md](../../CLAUDE.md), [efficiency policy](07-token-efficiency-policy.md), [context pack](CONTEXT-PACK.md).

## Start a brief
1. Read `/mnt/project-files/briefs-0915/COMMON-A2A.md` (message format, ledger, token rules) and only your brief line (`grep B1NN-NN <batch file>`).
2. Read the module capsule `docs/org/capsules/<module>.md` (max 60 lines) before any source file. Capsules land with branch `task/B132-07`; until it is merged, read them there (`git show origin/task/B132-07:docs/org/capsules/<module>.md`).
3. Set up the container once: `python3 scripts/org/cloud_setup.py && source /tmp/ac-env.sh` (Node, pnpm install, local Postgres and Redis).
4. Branch `task/<ID>` off the base the brief names (default: the PR 120 head). Never push to `main`.

## Run only the touched spec
Backend unit, from `apps/backend`: `TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand <path>`

| Module (capsule) | Path |
|---|---|
| finance_ledger | `src/modules/finance-ledger src/workflows/finance` |
| order_ops | `src/modules/order-ops src/workflows/order-ops` |
| payments_stripe | `src/modules/stripe-checkout src/api/guards/__tests__` |
| pricing_floor | `src/lib/pricing src/modules/pricing` |
| supplier_orders | `src/modules/supplier-order src/workflows/supplier-orders` |
| notifications | `src/modules/notifications src/subscribers` |
| retention_gdpr | `src/modules/privacy-request src/jobs/__tests__` |
| support | `src/modules/support src/api/admin/ac/support` |
| admin_authz_audit | `src/api/admin/ac/__tests__ src/api/__tests__` |

- Module storage specs (`modules/*/__tests__/*.spec.ts` with a database) need `TEST_TYPE=integration:modules` and the local Postgres from step 3.
- Storefront: `pnpm --filter storefront test`. Types and lint: `pnpm typecheck && pnpm lint` in the app.
- Docs and scripts: `python3 scripts/check_docs.py` and `python3 -m unittest discover -s scripts/tests`.
- Noisy runs: `scripts/org/quiet.sh <cmd>` keeps the log in a file and prints only the summary and failures.

## Report
- Write the report to `/mnt/project-files/reports-0915/<ID>.md`, then `bash /mnt/project-files/state/ledger.sh append DONE <ID> sha=<8> br=<branch> gates=<g:ok,...> rep=reports-0915/<ID>.md`.
- The chat reply is the one A2A line plus at most two sentences. No progress posts and no polling: you are done when you push and report.

## Pitfalls seen this week
- `/mnt/project-files` is mounted noexec: always run its scripts as `bash <path>`, never `./<path>`.
- Fake secrets in tests are built by concatenation (`"sk_" + "live_" + "x"`) so secret scanners and push protection stay quiet.
- `scripts/ops/migration_check.py --db` needs Postgres (step 3); the static checks run without it.
- Regenerate the module map last, after every other edit: `python3 scripts/org/module_map.py` (CI runs `--check`).
- Review numbers have collided before (IR-W2-97 was used twice): claim one with `python3 scripts/org/next_ir.py --claim` (reads reviews/ and the ledger, creates the file atomically).
- A shallow clone pushes thin packs only with `git -c push.negotiate=true push`.

## Pull requests
Open no PR unless the brief or the owner asks. Merges follow D-019: only the lead merges, with green CI on the exact head and an accepted review.
