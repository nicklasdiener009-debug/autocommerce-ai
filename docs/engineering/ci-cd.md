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
| Format / lint / type check | — | Pending stack (D-010) | per stack |
| Unit and integration tests | — | Pending stack | per stack |
| Contract / e2e tests | — | Pending stack | per stack |
| Dependency and vulnerability audit | — | Pending stack (Dependabot alerts available on Free) | per stack |
| Build artefacts / images | — | Pending stack | per stack |
| Deploy (staging, production) | — | Future; owner approval | see below |

## Triggers
`pull_request` (all branches targeting any base) and `push` to `main`. A `concurrency` group per workflow and ref cancels superseded runs. Scheduled and `workflow_dispatch` triggers are added only when a job needs them. Never `pull_request_target` or `workflow_run` with untrusted code without a security review.

## Required checks
Target set once protection is available: `docs`, `tooling-tests`, `workflow-lint` (plus stack jobs later). Check names equal the job `name`. They can be marked required only after they have run once on GitHub.

## Secrets and permissions
- Top-level `permissions: contents: read`; a job requests more only with a stated reason.
- No secrets are used by the current jobs. Future secrets live in GitHub Actions secrets or environment secrets, are referenced by name, scoped to environments, and are never echoed.
- Third-party actions: only `actions/checkout` and `actions/setup-python`, major-version tags (`actions/checkout@v5`, `actions/setup-python@v6`, bumped from v4/v5 because those target the deprecated Node 20). **Follow-up (A-005):** pin to full commit SHAs (with a comment naming the version) and let Dependabot update them; not done now because this environment cannot look up SHAs.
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
```
Python 3.11+ is enough for the first two. See [local development](local-development.md).

## Future deployments
No deploy exists. When the stack is approved: build once, promote the same artefact; staging deploy automatic from `main` only after owner approval of the pipeline; production deploy manual with owner approval, via GitHub Environments with required reviewers (availability depends on plan); rollback by redeploying the previous artefact; database migrations backward compatible; no deploy workflow without a reviewed rollback plan. Secrets for deploy only in environment-scoped secrets.

## Dependabot
`.github/dependabot.yml` updates the `github-actions` ecosystem weekly (available on Free). Language ecosystems are added after stack approval.

## Pending stack approval (D-010)
Stack jobs, caching, matrix versions, build/publish steps, container scanning and deploy targets are filled in after the decision ([options](../architecture/technology-stack-evaluation.md)).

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
