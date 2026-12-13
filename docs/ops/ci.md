# CI caching and skip rules

Status: authoritative (B137-03, 2026-12-13)
Owner: CEO

What the workflows in [`.github/workflows`](../../.github/workflows/) cache, when heavy jobs are skipped, and what a skip does and does not mean. Process rules (merge only on green) are in [CLAUDE.md](../../CLAUDE.md) and [git-workflow.md](../engineering/git-workflow.md); this page documents the mechanics only.

## Workflows
| File | Required checks | Runs on |
|---|---|---|
| `ci.yml` | `docs`, `tooling-tests`, `workflow-lint`, `secrets` | every PR and push to `main`, never skipped |
| `stack-ci.yml` | `stack` | every PR and push to `main`; heavy `stack-run` only for code changes |
| `e2e.yml` | `backend-integration`, `stripe-gate`, `e2e` | PRs, `main`, manual `workflow_dispatch`; heavy jobs only for code changes |

## Cache
- **pnpm store:** `actions/setup-node` with `cache: pnpm` in `stack-ci.yml` (`stack-run`) and `e2e.yml` (integration shards and the Stripe e2e job). The key comes from `pnpm-lock.yaml`, so a lockfile change is a cold cache; installs always use `--frozen-lockfile`.
- **Not cached:** the Playwright browser (`playwright install --with-deps chromium` runs each time), Next.js and Turbo build output, the Medusa `.medusa` build, Postgres and Redis (fresh service containers per job), and the Stripe CLI (downloaded by pinned version and SHA-256).
- Python jobs install nothing beyond the standard library (scripts are stdlib only), so they have no cache.
- Pinned action SHAs and the Node version (`.nvmrc`) are part of the cache behaviour: changing either changes the runner image or toolchain, not the pnpm store.

## Skip rules
1. **Docs-only PRs.** `stack-ci.yml` and `e2e.yml` start with a `changes` job that lists the PR's files through the GitHub API. `code=true` when any file matches `apps/`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `turbo.json`, `.nvmrc` or the workflow's own file; otherwise the heavy jobs are skipped by `if:` and report as skipped. A workflow-level `paths:` filter is not used on purpose: it would leave the required checks unreported and block the merge.
2. **Pushes to `main`, and a failed file listing, always count as code** (`code=true`): the filter fails towards running everything.
3. **Aggregate checks never skip.** `stack`, `backend-integration`, `stripe-gate` and `e2e` run with `if: always()` and read their needs: success when every shard passed, or when all were skipped on a docs-only change; failure otherwise.
4. **Stripe browser e2e needs the CI secret.** `STRIPE_TEST_SECRET_KEY` missing (fork PRs, secret not added) sets `stripe=false`, and the e2e job is skipped with a notice. This is **not a pass**: the `e2e` check reports success only so the required check does not block, with a `NOT RUN` warning. A key that is not `sk_test_`/`rk_test_` fails the run. Cloud threads cannot run these journeys; the result comes from CI on the exact head.
5. **Concurrency.** Each workflow cancels an older run of the same ref when a new push arrives (`cancel-in-progress`), so only the latest head's run counts. Check the run's head SHA before reading a result.

## Sharding
`backend-integration-shard` runs five matrix jobs: module tests plus HTTP specs split `--shard=1/4` to `4/4`. One fresh Node process per shard, because a single process ran out of its 4 GB heap after 20 to 37 specs (PR 102). A new HTTP spec needs no registration; the shards balance by file. A shard failing alone usually means a spec leaks state or a fixed port clash, so re-run only that shard.

## Local equivalents
Run only what you touched: `pnpm test:integration:http -- <spec>` in `apps/backend` (one HTTP run at a time per container, fixed port), wrapped in `scripts/org/quiet.sh`. Full suites run once before reporting; CI repeats everything.

## Change log
- 2026-12-13 B137-03: created from the workflow files on `main`.
