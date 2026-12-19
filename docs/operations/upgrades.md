# Upgrades and dependency pins

Status: proposed
Owner: CEO (B168-06); a Medusa major or minor upgrade needs the owner's go-ahead because of D-017

What is pinned, what stays dormant, and the safe order for an upgrade. Check drift at any time with `python3 -I scripts/ops/lockfile_drift.py` (no network, no CI needed; unit tests in `scripts/tests/test_lockfile_drift.py`).

## What is pinned today

| Item | Pin | Where |
|---|---|---|
| Medusa framework family (`@medusajs/medusa`, `framework`, `cli`, `admin-sdk`, `admin-shared`, `caching`, `dashboard`, `draft-order`, `eslint-plugin`, `test-utils`) | exactly `2.23.1`, no `^` or `~` | `apps/backend/package.json` |
| `@medusajs/ui` | exactly `4.3.1` (versioned on its own line) | `apps/backend/package.json` |
| Node | `>=26.13.0 <27` | root `package.json` engines |
| pnpm | `pnpm@10.28.0` | root `packageManager` |
| Lockfile format | `lockfileVersion: '9.0'`; `pnpm.overrides` for `@types/react`, `@types/react-dom`, `tsconfig-paths` and two transitive pins are recorded in the lockfile | `pnpm-lock.yaml` |

Older architecture docs mention Medusa 2.23.0 (the version installed at the start); the lockfile and `package.json` are the truth. D-017's first draft said "pin Medusa below 2.19"; the owner-delegated outcome of OD-2 was to accept the newer versions and never use a licence key ([verification spike](../architecture/verification-spike.md)). The pin is therefore on exact versions, not on a major.

## Enterprise packages kept dormant (D-017)

From Medusa 2.19 the install contains three proprietary Enterprise Edition packages: `@medusajs/rbac`, `@medusajs/audit` and `@medusajs/auth-oidc`. They appear in the lockfile as transitive packages of the Medusa dashboard and core and are **not** direct dependencies, not listed in `medusa-config.ts`, and no licence key variable exists in the repository. Our own audit log is the `admin-audit` module (B130-01). `lockfile_drift.py` fails if any of the three becomes a direct dependency or `medusa-config.ts` mentions one or a licence key. After every upgrade also confirm that no new `@medusajs/*` package with a proprietary licence appeared (`grep -n "SEE LICENSE" node_modules/@medusajs/*/package.json` after install, plus the release notes).

## Safe upgrade procedure

1. **Decide and read.** Read the Medusa release notes between 2.23.1 and the target, with extra attention to migrations, workflow and locking changes, payment and order modules, and any new Enterprise package. Record the target in the register as a decision. Security fixes may skip waiting for the next batch, nothing else does.
2. **Branch.** `task/<ID>-medusa-upgrade`, one change only: bump every `@medusajs/*` entry in `apps/backend/package.json` to the same exact version, `pnpm install` (never `--no-frozen-lockfile` elsewhere), commit `package.json` and `pnpm-lock.yaml` together.
3. **Local gates.** `python3 -I scripts/ops/lockfile_drift.py`, `python3 scripts/check_docs.py`, `scripts/org/quiet.sh pnpm --filter backend typecheck`, `... lint`, the backend unit tests, the storefront tests and `pnpm build`.
4. **Database.** Run the migrations against a copy of the staging database (`.github/workflows/migrations.yml` shows the exact sequence), then roll back from the backup once to prove the restore path ([backup-restore.md](backup-restore.md)).
5. **Money lifecycle first.** Run the money specs alone before the rest, because a regression there is the costly one: `apps/backend/integration-tests/http/lifecycle.spec.ts`, `money-consistency.spec.ts` and `stripe-fixture-money.spec.ts` (the reference run for this procedure is the money lifecycle spec at commit 29b6b019 named in B168-06; the commit is not in the shallow clone available when this was written, so re-check the hash in the real repository). Command: `pnpm --filter backend test:integration:http -- <spec>`. The HTTP suite uses a fixed port: one run at a time.
6. **Full HTTP suite and e2e.** The whole `test:integration:http` run, then the storefront e2e workflow. Stable known failures are listed in the ledger; any new failure blocks.
7. **Staging first.** Deploy the branch to staging ([staging-runbook.md](staging-runbook.md)), run the self-service and checkout journeys with Stripe test mode, watch the alerts for a day with sweeps on.
8. **Independent review** of the diff (security and money are in scope for every Medusa bump), then merge per D-019 with green CI on the exact head.
9. **Production** only after staging has been clean and with the rollback ready ([rollback-playbooks.md](rollback-playbooks.md)): previous image tag, database backup from just before, the old lockfile in git.

## Other dependencies

Dependabot proposes the rest ([`.github/dependabot.yml`](../../.github/dependabot.yml)). Take them in small batches, run the same local gates, and never merge a major of Stripe, Next.js or Medusa-adjacent packages in the same pull request as a Medusa bump.

## Rules

1. Exact versions for every `@medusajs/*` package; the family moves together.
2. `package.json` and `pnpm-lock.yaml` change in one commit; CI and deploys use `--frozen-lockfile`.
3. No licence key, no Enterprise feature, no new top-level technology without a decision.
