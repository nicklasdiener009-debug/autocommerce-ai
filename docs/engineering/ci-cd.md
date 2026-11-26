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
| Integration tests | — | Added with the first module that has them (Postgres service container) | `test:integration:*` |
| Contract / e2e tests | — | Added with the first user-facing flow (Playwright, on merge or nightly to save minutes) | — |
| Dependency and vulnerability audit | Dependabot | npm + GitHub Actions, weekly | — |
| Build | `stack` (stack-ci.yml) | Yes (defined) | `pnpm build` (`medusa build`, `next build`); no artefacts published |
| Deploy (staging, production) | — | Future; owner approval | see below |

## Triggers
`ci.yml`: `pull_request` (all branches targeting any base) and `push` to `main`. `stack-ci.yml`: the same events, but only when files under `apps/**`, the root package/workspace/Turbo config, `.nvmrc` or the workflow itself change, so doc-only PRs cost no stack minutes. A `concurrency` group per workflow and ref cancels superseded runs. Scheduled and `workflow_dispatch` triggers are added only when a job needs them. Never `pull_request_target` or `workflow_run` with untrusted code without a security review.

## Required checks
Target set once protection is available: `docs`, `tooling-tests`, `workflow-lint` plus `stack` from `stack-ci.yml`. Because of its path filter, `stack` does not run on doc-only PRs; if it is ever made required, either drop the path filter or add a no-op job with the same name for skipped paths. Check names equal the job `name`. They can be marked required only after they have run once on GitHub.

## Secrets and permissions
- Top-level `permissions: contents: read`; a job requests more only with a stated reason.
- No secrets are used by the current jobs. Future secrets live in GitHub Actions secrets or environment secrets, are referenced by name, scoped to environments, and are never echoed.
- Third-party actions: `actions/checkout`, `actions/setup-python`, `actions/setup-node@v6` and `pnpm/action-setup@v4` (stack-ci.yml), major-version tags (`actions/checkout@v5`, `actions/setup-python@v6`, bumped from v4/v5 because those target the deprecated Node 20). **Follow-up (A-005):** pin to full commit SHAs (with a comment naming the version) and let Dependabot update them; not done now because this environment cannot look up SHAs.
- Each job has `timeout-minutes`. Forks/untrusted PRs get no secrets.
- Secret scanning and code scanning on private repos require paid GitHub Advanced Security: **not available on the current plan; owner decision** ([security baseline](../security/security-baseline.md#github-security-settings-current-state)).

## Secret scanning job
`secrets` runs gitleaks from its official Docker image (`zricethezav/gitleaks`, MIT licence, free) against the full git history (`fetch-depth: 0`, `--redact`). It replaces GitHub secret scanning, which is paid for private repositories. Locally: `docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:v8.18.4 detect --source /repo --redact`.

## Choice: actionlint
Run through its official Docker image on the GitHub-hosted runner (Docker is preinstalled): no download script, no extra action, version pinned in the command (`1.7.7`). Pinning the image by digest is a follow-up with the SHA pinning. Locally: `docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint:1.7.7`. First executed on GitHub on 2026-11-26 (PR #1): passed. Pinned by digest since 2026-11-26 (digest taken from the CI pull log of run 45730667273; security review M-2 closed). Dependabot does not see images in `run:` steps, so check the actionlint and gitleaks versions by hand monthly.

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
- 2026-11-26 T-001-07 (AG-001-07): stack CI (`stack-ci.yml`), stage table, triggers and path filters, npm Dependabot, free-minutes budget.

[deliberate broken link for R-113, reverted next commit](does-not-exist.md)
