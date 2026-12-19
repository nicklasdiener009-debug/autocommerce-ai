# CI/CD design

Status: proposed
Owner: GitHub/DevOps (AG-001-02)

**State: running.** `.github/workflows/ci.yml` first ran on 2026-11-26 on PR #1 (run 45729196795: `workflow-lint` and `tooling-tests` passed; `docs` failed until the architecture documents landed, as designed). No check is required by any protection (none is available on the current plan, see [git workflow](git-workflow.md#branch-protection-plan)). Nothing here claims CI is active.

## Pipeline stages
| Stage | Job | Exists now | Command |
|---|---|---|---|
| Docs check | `docs` | Yes (defined) | `python3 scripts/check_docs.py` |
| Tooling tests | `tooling-tests` | Yes (defined) | `python3 -m unittest discover -s scripts/tests -v` |
| Workflow lint | `workflow-lint` | Yes (defined) | `actionlint` via official image `rhysd/actionlint:1.7.7` |
| Format / lint / type check | `stack` (stack-ci.yml) | Yes (defined; first GitHub run pending) | `pnpm format:check`, `pnpm lint`, `pnpm typecheck` |
| Unit tests | `stack` (stack-ci.yml) | Yes (defined) | `pnpm test` |
| Integration tests | `backend-integration` (e2e.yml) | Yes (defined, PROMPT-002) | `test:integration:modules`, `test:integration:http` on Postgres 16 + Redis 7 service containers |
| Contract / e2e tests | `e2e` (e2e.yml), gated by `stripe-gate` | Yes (defined, PROMPT-002) | Playwright with real Stripe TEST mode, see below |
| Dependency and vulnerability audit | Dependabot | npm + GitHub Actions, weekly | — |
| Build | `stack` (stack-ci.yml) | Yes (defined) | `pnpm build` (`medusa build`, `next build`); no artefacts published |
| Deploy (staging, production) | — | Future; owner approval | see below |

## Triggers
`ci.yml`: `pull_request` (all branches targeting any base) and `push` to `main`. `stack-ci.yml` and `e2e.yml` (which also has `workflow_dispatch`): the same events, but only when files under `apps/**`, the root package/workspace/Turbo config, `.nvmrc` or the workflow itself change, so doc-only PRs cost no stack minutes. A `concurrency` group per workflow and ref cancels superseded runs. Scheduled and `workflow_dispatch` triggers are added only when a job needs them. Never `pull_request_target` or `workflow_run` with untrusted code without a security review.

## Required checks
Target set once protection is available: `docs`, `tooling-tests`, `workflow-lint` plus `stack` from `stack-ci.yml`. Because of its path filter, `stack` does not run on doc-only PRs; if it is ever made required, either drop the path filter or add a no-op job with the same name for skipped paths. Check names equal the job `name`. They can be marked required only after they have run once on GitHub.

## Secrets and permissions
- Top-level `permissions: contents: read`; a job requests more only with a stated reason.
- No secrets are used by the current jobs. Future secrets live in GitHub Actions secrets or environment secrets, are referenced by name, scoped to environments, and are never echoed.
- Third-party actions, each pinned to a full commit SHA with a `# vX.Y.Z` comment (A-005, done 2026-11-26): `actions/checkout` v7.0.1, `actions/setup-python` v7.1.0 (ci.yml), `actions/setup-node` v7.1.0 and `pnpm/action-setup` v6.1.1 (stack-ci.yml). SHAs were read with `git ls-remote` from the official repositories (commit SHA, dereferenced for annotated tags). Dependabot (`.github/dependabot.yml`) updates SHA pins and their comments.
- Each job has `timeout-minutes`. Forks/untrusted PRs get no secrets.
- Secret scanning and code scanning on private repos require paid GitHub Advanced Security: **not available on the current plan; owner decision** ([security baseline](../security/security-baseline.md#github-security-settings-current-state)).

## Security sweep (B143-06, 2026-12-13)
Checked on the PR 120 head: every workflow has top-level `permissions: contents: read` (the two `changes` jobs add `pull-requests: read`, commented); every action is pinned to a commit SHA and every checkout has `persist-credentials: false`; no `pull_request_target`, `workflow_run` or `issue_comment` trigger; no `${{ }}` expansion of event data in `run:` (matrix values now pass through `env`); secrets are step-scoped, the Stripe key is never echoed, CI-only secrets are random and masked, logs are redacted before the `e2e-results` upload. Fixed: `postgres:16` and `redis:7` service images in `stack-ci.yml` and `migrations.yml` pinned by digest. Tools: actionlint 1.7.7 clean; zizmor (offline, auditor persona) leaves only `secrets-outside-env` (the Stripe TEST key is a repository secret, not an environment secret: owner item 4 below).

Known gap: when `STRIPE_TEST_SECRET_KEY` is not available (forks, Dependabot PRs: Dependabot runs get only Dependabot secrets) the required `e2e` check reports success with an `e2e NOT RUN` warning so the check is never left skipped. A green `e2e` on such a PR does not mean Playwright ran: read the warning before merging dependency bumps.

### Owner GitHub settings (manual, not reachable from cloud sessions)
1. Ruleset or branch protection on `main`: pull request required, required checks `docs`, `tooling-tests`, `workflow-lint`, `caddy-validate`, `secrets`, `stack`, `backend-integration`, `stripe-gate`, `e2e`; block force pushes and deletion; dismiss stale approvals on new commits; merge commits allowed (D-019).
2. Settings > Actions > General: default workflow permissions "Read repository contents"; untick "Allow GitHub Actions to create and approve pull requests"; allow only GitHub-owned actions plus `pnpm/action-setup`, and tick "Require actions to be pinned to a full-length commit SHA" if offered.
3. Fork pull request workflows: require approval for all outside contributors (the repository is public, so anyone can open a PR).
4. `STRIPE_TEST_SECRET_KEY`: use a restricted `rk_test_` key; optionally move it into an environment (for example `stripe-test`, deployment branches limited) and, if Dependabot PRs should run the real e2e, add the same TEST key as a Dependabot secret.
5. Security > Code security: Dependabot alerts and security updates on; because the repository is public, secret scanning, push protection and CodeQL default setup are free: turn them on (the "paid only" note below applies to private repositories). Enable private vulnerability reporting (`SECURITY.md` exists).

## Secret scanning job
`secrets` runs gitleaks from its official Docker image (`zricethezav/gitleaks`, MIT licence, free) against the full git history (`fetch-depth: 0`, `--redact`). It replaces GitHub secret scanning, which is paid for private repositories. Locally: `docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:v8.18.4 detect --source /repo --redact`.

## Choice: actionlint
Run through its official Docker image on the GitHub-hosted runner (Docker is preinstalled): no download script, no extra action, version pinned in the command (`1.7.7`). Locally: `docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint:1.7.7`. First executed on GitHub on 2026-11-26 (PR #1): passed. Pinned by digest since 2026-11-26 (digest taken from the CI pull log of run 45730667273; security review M-2 closed). Dependabot does not see images in `run:` steps, so check the actionlint and gitleaks versions by hand monthly.

## Failure handling
1. A red check blocks merging by process now, by protection later.
2. Read the failing job log; reproduce locally with the same command (below).
3. Fix on the same branch with a new commit; do not rerun repeatedly hoping for green. Flaky failures get a task, not a retry habit.
4. Never disable or skip a check to merge; changing CI is its own reviewed PR.
5. If CI itself is broken on `main`, the owner decides: revert the breaking merge (preferred) or a `hotfix/` PR.

## Branch protection integration
When the owner enables protection, require the three checks above, up-to-date branches and PR-only merges to `main` (full table: [git workflow](git-workflow.md#branch-protection-plan)). Until then the same expectations are a process rule.

## Local reproduction
```
python3 scripts/check_docs.py
python3 -m unittest discover -s scripts/tests -v
docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint:1.7.7
pnpm check                      # stack checks, same order as stack-ci.yml
```
Python 3.11+ is enough for the first two; the stack checks need Node 26.13.1 and pnpm 10.28.0. See [local development](local-development.md).

## Future deployments
No deploy exists. When the stack is approved: build once, promote the same artefact; staging deploy automatic from `main` only after owner approval of the pipeline; production deploy manual with owner approval, via GitHub Environments with required reviewers (availability depends on plan); rollback by redeploying the previous artefact; database migrations backward compatible; no deploy workflow without a reviewed rollback plan. Secrets for deploy only in environment-scoped secrets.

## Dependabot
`.github/dependabot.yml` updates the `github-actions` ecosystem weekly (available on Free). The `npm` ecosystem (root, covering the pnpm workspace) is updated weekly with at most 5 open PRs; `@medusajs/*` and Next.js/React updates are grouped so related packages move together.

## Stack CI (D-010)
`.github/workflows/stack-ci.yml` has one job, `stack` (ubuntu-latest, 15-minute timeout, `permissions: contents: read`, checkout without persisted credentials). It runs: pnpm (version from `packageManager`) → Node from `.nvmrc` with the pnpm store cache → `pnpm install --frozen-lockfile` → `format:check` → `lint` → `typecheck` → `test` → `build`. Telemetry is disabled through env variables. No secrets are used.

**Free-minutes budget.** The private repo on GitHub Free includes $12/month of Actions compute, about 2,000 Linux 2-core minutes ([technology-stack-evaluation](../architecture/technology-stack-evaluation.md), area 16). Locally the whole sequence takes well under a minute after install (lint 3 s, typecheck 3 s, build 12 s on 2026-11-26). **GUESS:** about 2–4 runner minutes per run including setup and install. Path filters, `cancel-in-progress` and a single job without a matrix keep usage down. No container scanning or deploy targets exist yet, and nothing is deployed.

## E2E workflow (PROMPT-002)
`.github/workflows/e2e.yml` runs on the same events and path filters as Stack CI plus `workflow_dispatch`; `permissions: contents: read`, `cancel-in-progress`, timeouts per job. Service images are pinned by digest (`postgres:16-alpine`, `redis:7-alpine`, digests read from Docker Hub 2026-11-26).

| Job | Runs when | Does |
|---|---|---|
| `stripe-gate` | always | Prints `STRIPE_TEST_SECRET_KEY present: yes/no` (never the value) in the log and job summary; fails if the secret is not an `sk_test_` key. This is the presence check for the owner-added secret, because the Actions secrets API is blocked from cloud sessions. |
| `backend-integration` | always | Backend module and HTTP integration tests on Postgres + Redis service containers; no secrets. |
| `e2e` | only if the gate found the secret | Stripe CLI 1.55.15 (release asset, SHA-256 checked) → `stripe listen --print-secret` gives the `whsec_` (masked) → install → migrate, `seed:demo`, CI admin user → build and start the backend (startup time measured) → `stripe listen --forward-to localhost:9000/hooks/payment/stripe-checkout_stripe-checkout` → publishable key read through the Admin API (`e2e/ci/publishable-key.mjs`) → build and start the storefront → Playwright desktop + mobile → summary (perf table, route sizes, wall time) → logs redacted (`whsec_`, `sk_`, `rk_`, `pk_` patterns) → artifact `e2e-results` (7 days). |

Without the secret (forks; before the owner added it) the `e2e` job is **skipped** and the gate posts a notice; a skipped job never counts as passed. The Stripe key is given only to the steps that need it (Stripe CLI, migrate/seed, backend start), never to the whole job, so dependency install scripts never see it. JWT, cookie and CI admin secrets are random per run and masked. Pull requests from forks get no secrets (GitHub default), so their Stripe job skips.

Free minutes: see [performance-baseline](../operations/performance-baseline.md#actions-minutes) (measured: about 10 billed minutes per E2E run).

## Coverage
| Requirement | Heading |
|---|---|
| Pipeline stages, now vs pending | Pipeline stages |
| Triggers | Triggers |
| Required checks | Required checks |
| Secrets and permissions | Secrets and permissions |
| Failure handling | Failure handling |
| Branch protection integration | Branch protection integration |
| Local reproduction | Local reproduction |
| Future deployments | Future deployments |

## Change log
- 2026-11-26 PROMPT-001 CEO (review fixes): CI state after first run; action versions; secrets job.
- 2026-11-26 PROMPT-001 CEO: actionlint and gitleaks images pinned by digest.
- 2026-11-26 CEO: actions bumped to current majors (PRs #2-#5) and pinned to commit SHAs (A-005, A-008).
- 2026-11-26 T-002-03 (AG-002-03): E2E workflow (integration tests, Stripe-gated Playwright), stage table; measured E2E minutes.
- 2026-12-13 B143-06: security sweep, service images pinned, owner GitHub settings list.
- 2026-11-26 T-001-07 (AG-001-07): stack CI (`stack-ci.yml`), stage table, triggers and path filters, npm Dependabot, free-minutes budget.
